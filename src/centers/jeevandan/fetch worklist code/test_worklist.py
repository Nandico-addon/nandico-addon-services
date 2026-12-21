"""Real local DICOM + HTTP regressions. No live HIMS or scanner requests."""
import configparser
import copy
import json
import os
from pathlib import Path
import re
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit
from unittest.mock import patch

from pydicom.dataset import Dataset
from pydicom.filebase import DicomBytesIO
from pydicom.filewriter import write_data_element
from pynetdicom import AE, _config
from pynetdicom.sop_class import ModalityWorklistInformationFind, Verification

_config.LOG_REQUEST_IDENTIFIERS = False
_config.LOG_RESPONSE_IDENTIFIERS = False
DAY = '20261015'
TOKEN = 'synthetic-worklist-token'


def order(modality='CT', day='2026-10-15'):
    code = 'MR' if modality == 'MRI' else modality
    return {'patientName': 'Synthetic Patient', 'patientAge': 30, 'birthDate': '1996-10-15',
        'mobileNumber': '+910000000000', 'referringDoctorName': 'Dr. Synthetic',
        'referringDoctorMobileNumber': '+910000000001', 'modality': modality,
        'testName': 'Synthetic investigation', 'orderId': '000' + code + day.replace('-', '')}


class WorklistTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temporary = tempfile.TemporaryDirectory(prefix='jeevandan-worklist-')
        cls.addClassCleanup(temporary.cleanup)
        cls.folder = Path(temporary.name) / 'portable app'
        cls.folder.mkdir()
        source = Path(__file__).resolve().parent
        for name in ['main.py', 'diagnose-startup.py']:
            shutil.copy2(source / name, cls.folder)
        shutil.copytree(source / 'utils', cls.folder / 'utils', ignore=shutil.ignore_patterns('__pycache__'))
        cls.calls, cls.mode = [], 'ok'

        class Fixture(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_GET(self):
                url = urlsplit(self.path)
                query = parse_qs(url.query)
                cls.calls.append({'method': 'GET', 'path': url.path, 'query': query,
                    'authenticated': self.headers.get('Authorization') == 'Bearer ' + TOKEN})
                if url.path != '/api/v1/worklist':
                    self.send_error(501)
                    return
                mode = cls.mode
                status = 401 if mode == 'auth' else 503 if mode == 'error' else 200
                modality = query.get('modality', [''])[0]
                day = query.get('startDate', [''])[0]
                if self.headers.get('Authorization') != 'Bearer ' + TOKEN:
                    status = 401
                if query.get('startDate') != query.get('endDate') or modality not in ('CT', 'MRI', 'MR', 'XR', 'US'):
                    status = 400
                rows = [order(modality, day)]
                if mode == 'empty':
                    rows = []
                if mode == 'duplicate':
                    rows.append(copy.deepcopy(rows[0]))
                if mode == 'conflict':
                    rows.append({**rows[0], 'testName': 'Conflicting investigation'})
                if mode == 'repeat-date':
                    rows[0]['orderId'] = '000SHARED'
                if mode == 'long-id':
                    rows[0]['orderId'] = '550e8400-e29b-41d4-a716-446655440000'
                if mode == 'id16':
                    rows[0]['orderId'] = '0000000000001234'
                if mode == 'missing-id':
                    del rows[0]['orderId']
                if mode == 'mismatch':
                    rows.append(order('US' if modality != 'US' else 'CT', day))
                payload = rows if mode == 'array' else {'orders': rows, 'count': len(rows)}
                if mode == 'shape':
                    payload = {'unexpected': True}
                if status != 200:
                    payload = {'error': 'Synthetic rejection'}
                body = b'<html>not JSON</html>' if mode == 'json' else json.dumps(payload).encode()
                if mode == 'redirect':
                    self.send_response(302)
                    self.send_header('Location', f'http://127.0.0.1:{cls.fixture.server_port}/never-follow')
                    self.end_headers()
                    return
                self.send_response(status)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', '99999999' if mode == 'large' else str(len(body)))
                self.end_headers()
                try:
                    self.wfile.write(body)
                except (BrokenPipeError, ConnectionResetError):
                    pass

            def do_POST(self):
                cls.calls.append({'method': 'POST', 'path': self.path})
                self.send_error(501)

        cls.fixture = ThreadingHTTPServer(('127.0.0.1', 0), Fixture)
        cls.addClassCleanup(cls.fixture.server_close)
        cls.addClassCleanup(cls.fixture.shutdown)
        threading.Thread(target=cls.fixture.serve_forever, daemon=True).start()
        cls.configuration = configparser.ConfigParser(interpolation=None)
        cls.configuration.read(source / 'config.txt', encoding='utf-8-sig')
        cls.configuration.set('jeevandan', 'simulation_url', f'http://127.0.0.1:{cls.fixture.server_port}/api/v1')
        cls.configuration.set('dicom', 'host', '127.0.0.1')
        cls.ports = cls.allocate_ports(cls.configuration)
        with (cls.folder / 'config.txt').open('w', encoding='utf-8') as handle:
            cls.configuration.write(handle)
        cls.env = {**os.environ, 'HIMS_JEEVANDAN_API_TOKEN': TOKEN}
        console = (cls.folder / 'console.log').open('w')
        cls.addClassCleanup(console.close)
        cls.process = subprocess.Popen([sys.executable, str(cls.folder / 'main.py'), '--test-date', '2026-10-15'],
            cwd=temporary.name, env=cls.env, stdout=console, stderr=subprocess.STDOUT)

        def stop():
            if cls.process.poll() is None:
                cls.process.terminate()
                try:
                    cls.process.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    cls.process.kill()
                    cls.process.wait(timeout=5)

        cls.addClassCleanup(stop)
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            if cls.process.poll() is not None:
                raise AssertionError((cls.folder / 'console.log').read_text())
            if 'app.ready' in cls.read_log():
                break
            time.sleep(0.05)
        else:
            raise AssertionError('Listeners failed to start: ' + cls.read_log())
        if cls.calls:
            raise AssertionError('Startup must not fetch worklists or submit reports')

    @staticmethod
    def allocate_ports(configuration):
        result = {}
        for modality in configuration['ris']:
            while True:
                with socket.socket() as probe:
                    probe.bind(('127.0.0.1', 0))
                    port = probe.getsockname()[1]
                if port not in result.values():
                    break
            result[modality.upper()] = port
            configuration.set('ris', modality, json.dumps({'port': port}))
        return result

    @classmethod
    def read_log(cls):
        p = cls.folder / 'jeevandan-worklist.log'
        return p.read_text(encoding='utf-8') if p.exists() else ''

    def setUp(self):
        type(self).mode = 'ok'

    def associate(self, modality, title='JEEVANDAN_MWL'):
        ae = AE(ae_title='SYNTHETIC_TEST')
        ae.add_requested_context(Verification)
        ae.add_requested_context(ModalityWorklistInformationFind)
        assoc = ae.associate('127.0.0.1', self.ports[modality], ae_title=title)
        self.assertTrue(assoc.is_established)
        return assoc

    def find(self, modality='CT', day=DAY, name='*', query=None, legacy=False):
        association = self.associate(modality)
        try:
            if query is None:
                query = Dataset()
                query.PatientName = name
                step = Dataset()
                step.Modality = modality
                step.ScheduledProcedureStepStartDate = day
                step.ScheduledStationAETitle = 'SCANNER_TEST'
                query.ScheduledProcedureStepSequence = [step]
            if legacy:
                with patch('pynetdicom.association.encode', self.encode_legacy_query):
                    replies = list(association.send_c_find(query, ModalityWorklistInformationFind))
            else:
                replies = list(association.send_c_find(query, ModalityWorklistInformationFind))
            return [status.Status for status, _ in replies], [item for status, item in replies if status.Status == 0xFF00]
        finally:
            association.release()

    @staticmethod
    def encode_legacy_query(dataset, implicit, little, deflated=False):
        # Preserve retired metadata on the wire, matching the original Fuji issue.
        assert little and not deflated
        stream = DicomBytesIO()
        stream.is_little_endian, stream.is_implicit_VR = little, implicit
        for element in dataset:
            if element.VR != 'SQ':
                write_data_element(stream, element)
                continue
            content = bytearray()
            for item in element.value:
                encoded = WorklistTests.encode_legacy_query(item, implicit, little)
                content.extend(struct.pack('<HHI', 0xFFFE, 0xE000, len(encoded)))
                content.extend(encoded)
            stream.write(struct.pack('<HHI', element.tag.group, element.tag.element, len(content)))
            stream.write(content)
        return stream.getvalue()

    def test_echo_all_listeners_does_not_fetch_hims(self):
        before = len(self.calls)
        for modality in self.ports:
            association = self.associate(modality)
            try:
                self.assertEqual(association.send_c_echo().Status, 0)
            finally:
                association.release()
        self.assertEqual(len(self.calls), before)

    def test_each_modality_fetches_its_api_code_and_returns_only_its_orders(self):
        for modality, api_code in [('CT', 'CT'), ('MR', 'MRI'), ('US', 'US'), ('DX', 'XR'), ('CR', 'XR')]:
            with self.subTest(modality=modality):
                type(self).mode = 'mismatch'
                statuses, items = self.find(modality)
                self.assertEqual(statuses, [0xFF00, 0])
                item = items[0]
                self.assertEqual(str(item.AccessionNumber), order(api_code)['orderId'])
                self.assertEqual(str(item.PatientID), str(item.AccessionNumber))
                self.assertEqual(item.ScheduledProcedureStepSequence[0].Modality, modality)
                call = self.calls[-1]
                self.assertEqual(call['query'], {'startDate': ['2026-10-15'], 'endDate': ['2026-10-15'], 'modality': [api_code]})
                self.assertTrue(call['authenticated'])

    def test_mapping_keeps_leading_zeros_names_age_birth_date_and_stable_uid(self):
        statuses, items = self.find()
        self.assertEqual(statuses, [0xFF00, 0])
        item = items[0]
        self.assertEqual(str(item.AccessionNumber), '000CT20261015')
        self.assertEqual(str(item.PatientName), 'Synthetic Patient')
        self.assertEqual(item.PatientAge, '030Y')
        self.assertEqual(item.PatientBirthDate, '19961015')
        self.assertEqual(item.PatientSex, '')
        self.assertEqual(str(item.ReferringPhysicianName), 'Dr. Synthetic')
        self.assertEqual(item.ScheduledProcedureStepSequence[0].ScheduledProcedureStepStartTime, '')
        self.assertEqual(item.ScheduledProcedureStepSequence[0].ScheduledStationAETitle, 'SCANNER_TEST')
        self.assertEqual(item.StudyInstanceUID, self.find()[1][0].StudyInstanceUID)

    def test_documented_array_and_observed_wrapper_are_both_supported(self):
        for mode in ('array', 'ok'):
            type(self).mode = mode
            self.assertEqual(self.find()[0], [0xFF00, 0])

    def test_sixteen_character_order_id_round_trips_without_changes(self):
        type(self).mode = 'id16'
        statuses, items = self.find()
        self.assertEqual(statuses, [0xFF00, 0])
        item = items[0]
        for value in [item.AccessionNumber, item.PatientID, item.StudyID, item.RequestedProcedureID,
                item.ScheduledProcedureStepSequence[0].ScheduledProcedureStepID]:
            self.assertEqual(str(value), '0000000000001234')

    def test_empty_and_identical_duplicate_orders(self):
        type(self).mode = 'empty'
        self.assertEqual(self.find()[0], [0])
        type(self).mode = 'duplicate'
        self.assertEqual(self.find()[0], [0xFF00, 0])

    def test_overlength_ids_are_rejected_not_truncated_and_conflicts_fail(self):
        for mode, code in [('long-id', 'HIMS_ORDER_ID_TOO_LONG'), ('missing-id', 'HIMS_RESPONSE_INVALID'), ('conflict', 'HIMS_ORDER_ID_CONFLICT')]:
            type(self).mode = mode
            self.assertEqual(self.find()[0], [0xC000])
            self.assertIn(code, self.read_log())

    def test_scanner_ranges_fetch_only_the_selected_day(self):
        before = len(self.calls)
        statuses, items = self.find(day='20261001-20261031')
        self.assertEqual(statuses, [0xFF00, 0])
        self.assertEqual([item.StudyDate for item in items], ['20261015'])
        self.assertEqual(len(self.calls), before + 1)
        self.assertEqual(self.calls[-1]['query']['startDate'], ['2026-10-15'])
        self.assertEqual(self.calls[-1]['query']['endDate'], ['2026-10-15'])
        before = len(self.calls)
        self.assertEqual(self.find(day='20261016')[0], [0])
        self.assertEqual(len(self.calls), before)

    def test_invalid_dates_and_query_sequences_fail_before_api_calls(self):
        before = len(self.calls)
        for value in ['20261016-20261015', '20260230', '-']:
            self.assertEqual(self.find(day=value)[0], [0xA900])
        query = Dataset()
        query.ScheduledProcedureStepSequence = [Dataset(), Dataset()]
        self.assertEqual(self.find(query=query)[0], [0xA900])
        self.assertEqual(len(self.calls), before)

    def test_siemens_empty_optional_sequences_and_real_filters(self):
        path = Path(__file__).resolve().parent / 'fixtures' / 'siemens-worklist-query.json'
        for modality in ['CT', 'MR']:
            query = Dataset.from_json(path.read_text())
            self.assertEqual(self.find(modality, query=query)[0], [0xFF00, 0])
            query.PatientID = 'OTHER-PATIENT'
            self.assertEqual(self.find(modality, query=query)[0], [0])
        query = Dataset.from_json(path.read_text())
        query.ReferencedStudySequence[0].ReferencedSOPInstanceUID = '1.2.3.4'
        self.assertEqual(self.find(query=query)[0], [0])

    def test_fuji_group_lengths_are_ignored_but_real_matching_keys_apply(self):
        path = Path(__file__).resolve().parent / 'fixtures' / 'fuji-worklist-query.json'
        query = Dataset.from_json(path.read_text())
        self.assertEqual(self.find('CR', query=query, legacy=True)[0], [0xFF00, 0])
        query.PatientName = 'Other*'
        self.assertEqual(self.find('CR', query=query, legacy=True)[0], [0])
        query.PatientName = ''
        query.PatientComments = 'UNSUPPORTED_MATCH'
        self.assertEqual(self.find('CR', query=query, legacy=True)[0], [0xA900])

    def test_upstream_errors_are_dicom_failures_and_redirects_are_not_followed(self):
        for mode, code in [('auth', 'HIMS_HTTP_401'), ('error', 'HIMS_HTTP_503'), ('json', 'HIMS_JSON_INVALID'),
                ('shape', 'HIMS_RESPONSE_INVALID'), ('large', 'HIMS_RESPONSE_TOO_LARGE'), ('redirect', 'HIMS_HTTP_302')]:
            type(self).mode = mode
            self.assertEqual(self.find()[0], [0xC000])
            self.assertIn(code, self.read_log())
        self.assertTrue(all(call['path'] == '/api/v1/worklist' for call in self.calls))
        self.assertTrue(all(call['method'] == 'GET' for call in self.calls))

    def test_default_logs_do_not_contain_patient_payloads_or_credentials(self):
        self.find()
        log = self.read_log()
        for sensitive in [TOKEN, 'Synthetic Patient', '+910000000000', 'Dr. Synthetic']:
            self.assertNotIn(sensitive, log)
        for event in ['app.ready', 'hims.response', 'worklist.query.completed']:
            self.assertIn(event, log)

    def test_portable_listener_diagnostic_needs_no_token_or_hims_request(self):
        with tempfile.TemporaryDirectory(prefix='jeevandan-diagnose-') as name:
            folder = Path(name)
            for file in ['main.py', 'diagnose-startup.py']:
                shutil.copy2(self.folder / file, folder)
            shutil.copytree(self.folder / 'utils', folder / 'utils', ignore=shutil.ignore_patterns('__pycache__'))
            configuration = copy.deepcopy(self.configuration)
            self.allocate_ports(configuration)
            configuration.set('jeevandan', 'token_file', '')
            with (folder / 'config.txt').open('w') as handle:
                configuration.write(handle)
            env = {**self.env, 'HIMS_JEEVANDAN_API_TOKEN': ''}
            before = len(self.calls)
            result = subprocess.run([sys.executable, str(folder / 'diagnose-startup.py')], cwd=name,
                env=env, capture_output=True, text=True, timeout=20)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn('PASS:', result.stdout)
            self.assertEqual(len(self.calls), before)

    def test_private_token_file_and_opt_in_payload_redaction_without_http(self):
        with tempfile.TemporaryDirectory(prefix='jeevandan-token-file-') as name:
            folder = Path(name)
            shutil.copytree(self.folder / 'utils', folder / 'utils', ignore=shutil.ignore_patterns('__pycache__'))
            configuration = copy.deepcopy(self.configuration)
            configuration.set('logging', 'log_payloads', 'true')
            with (folder / 'config.txt').open('w') as handle:
                configuration.write(handle)
            (folder / 'api-token.txt').write_text(TOKEN + '\n')
            (folder / 'probe.py').write_text("from utils.utils import api_token, log_payload\nassert api_token == 'synthetic-worklist-token'\nlog_payload('synthetic.probe', {'secret': api_token, 'patient': 'Synthetic Diagnostic'})\n")
            before = len(self.calls)
            result = subprocess.run([sys.executable, str(folder / 'probe.py')], cwd=name,
                env={**self.env, 'HIMS_JEEVANDAN_API_TOKEN': ''}, capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            log = (folder / 'jeevandan-worklist.log').read_text()
            self.assertIn('Synthetic Diagnostic', log)
            self.assertIn('[REDACTED]', log)
            self.assertNotIn(TOKEN, log + result.stdout + result.stderr)
            self.assertEqual(len(self.calls), before)

    def test_untrusted_api_configuration_fails_without_a_request_or_token_leak(self):
        with tempfile.TemporaryDirectory(prefix='jeevandan-config-') as name:
            folder = Path(name)
            shutil.copytree(self.folder / 'utils', folder / 'utils', ignore=shutil.ignore_patterns('__pycache__'))
            configuration = copy.deepcopy(self.configuration)
            configuration.set('jeevandan', 'base_url', 'https://example.invalid/api/v1')
            with (folder / 'config.txt').open('w') as handle:
                configuration.write(handle)
            (folder / 'probe.py').write_text('from utils import utils\n')
            before = len(self.calls)
            result = subprocess.run([sys.executable, str(folder / 'probe.py')], cwd=name,
                env=self.env, capture_output=True, text=True, timeout=10)
            self.assertNotEqual(result.returncode, 0)
            log = (folder / 'jeevandan-worklist.log').read_text()
            self.assertIn('JEEVANDAN_BASE_URL_INVALID', log)
            self.assertNotIn(TOKEN, log + result.stdout + result.stderr)
            self.assertEqual(len(self.calls), before)

    def probe(self, code, configuration=None, args=None):
        with tempfile.TemporaryDirectory(prefix='jeevandan-probe-') as name:
            folder = Path(name)
            for file in ['main.py', 'diagnose-startup.py']:
                shutil.copy2(self.folder / file, folder)
            shutil.copytree(self.folder / 'utils', folder / 'utils', ignore=shutil.ignore_patterns('__pycache__'))
            configuration = copy.deepcopy(configuration or self.configuration)
            self.allocate_ports(configuration)
            with (folder / 'config.txt').open('w') as handle:
                configuration.write(handle)
            (folder / 'probe.py').write_text(code)
            command = [sys.executable, str(folder / 'probe.py')] if args is None else [sys.executable, str(folder / 'main.py'), *args]
            result = subprocess.run(command, cwd=name, env=self.env, capture_output=True, text=True, timeout=20)
            self.assertEqual(result.returncode, 0, result.stderr)
            return result


    def test_today_midnight_and_custom_day_without_http(self):
        before = len(self.calls)
        self.probe("""import main
from datetime import datetime,date
for instant,expected in [('2026-12-19T18:29:59+00:00','2026-12-19'),('2026-12-19T18:30:00+00:00','2026-12-20'),('2026-12-31T18:30:00+00:00','2027-01-01'),('2028-02-28T18:30:00+00:00','2028-02-29')]:
    assert main.select_query_day('',now=datetime.fromisoformat(instant)).isoformat()==expected
assert main.select_query_day('',main.parse_test_date('2026-11-01'))==date(2026,11,1)
assert main.patient_age({'patientAge':'45Y0M'},date(2026,12,21))=='045Y'
""")
        self.assertEqual(len(self.calls),before)

    def test_fetch_only_cli_today_and_custom_date_use_the_selected_api_modality(self):
        result=self.probe('',args=['--fetch-only','--modality','CT','--test-date','2026-11-01'])
        self.assertEqual(json.loads(result.stdout)[0]['orderId'],'000CT20261101')
        self.assertEqual(self.calls[-1]['query'],{'startDate':['2026-11-01'],'endDate':['2026-11-01'],'modality':['CT']})
        from datetime import datetime,timezone,timedelta
        ist=timezone(timedelta(hours=5,minutes=30))
        before=datetime.now(ist).date().isoformat()
        self.probe('',args=['--fetch-only','--modality','MR'])
        after=datetime.now(ist).date().isoformat()
        self.assertIn(self.calls[-1]['query']['startDate'][0],[before,after])
        self.assertEqual(self.calls[-1]['query']['startDate'],self.calls[-1]['query']['endDate'])
        self.assertEqual(self.calls[-1]['query']['modality'],['MR'])

    def test_normal_scanner_app_fetches_only_today_even_for_a_broad_date_range(self):
        from datetime import datetime, timedelta, timezone
        ist = timezone(timedelta(hours=5, minutes=30))
        before_day = datetime.now(ist).strftime('%Y-%m-%d')
        before_calls = len(self.calls)
        self.probe("""import main, json
from pydicom.dataset import Dataset
from pynetdicom import AE
from pynetdicom.sop_class import ModalityWorklistInformationFind
assert main.TEST_DATE is None
port = json.loads(main.ris_dict['ct'])['port']
server = main.create_worklist_server('CT', port)
ae = AE(ae_title='TODAY_TEST')
ae.add_requested_context(ModalityWorklistInformationFind)
association = ae.associate('127.0.0.1', port, ae_title='JEEVANDAN_MWL')
try:
    assert association.is_established
    query = Dataset()
    step = Dataset()
    step.Modality = 'CT'
    query.ScheduledProcedureStepSequence = [step]
    step.ScheduledProcedureStepStartDate = '20000101'
    assert [status.Status for status, _ in association.send_c_find(query, ModalityWorklistInformationFind)] == [0]
    step.ScheduledProcedureStepStartDate = '20000101-20991231'
    assert [status.Status for status, _ in association.send_c_find(query, ModalityWorklistInformationFind)] == [0xFF00, 0]
finally:
    association.release()
    server.shutdown()
    server.server_close()
""")
        after_day = datetime.now(ist).strftime('%Y-%m-%d')
        self.assertEqual(len(self.calls), before_calls + 1)
        call = self.calls[-1]
        self.assertIn(call['query']['startDate'][0], [before_day, after_day])
        self.assertEqual(call['query']['startDate'], call['query']['endDate'])



if __name__ == '__main__':
    unittest.main()
