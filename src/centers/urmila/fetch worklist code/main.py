"""Urmila scanner-triggered MWL app, following the supplied MediMind layout."""
import argparse
import json
import logging
import re
import signal
import threading
from time import monotonic
from uuid import uuid4
from datetime import date, datetime, timedelta, timezone

from pydicom.dataset import Dataset
from pydicom.uid import generate_uid
from pynetdicom import AE, evt, _config
from pynetdicom.sop_class import ModalityWorklistInformationFind, Verification

from utils.utils import (config, healer_helper_logger, log_payload, request_id,
    create_session, worklist_url, timeout_seconds, group_id, blank_modality)


ris_dict = dict(config.items('ris'))
ae_instances = {}
stop_event = threading.Event()
IST = timezone(timedelta(hours=5, minutes=30))
MAX_RESPONSE_BYTES = 5 * 1024 * 1024
TEST_DATE = None


def validate_listener_config():
    title = config.get('dicom', 'ae_title', fallback='URMILA_MWL')
    if not 1 <= len(title) <= 16 or not title.isascii() or any(ord(c) < 32 or c == '\\' for c in title) or not title.strip():
        raise ValueError('DICOM_AE_TITLE_INVALID')
    ports = set()
    if not ris_dict:
        raise ValueError('DICOM_LISTENERS_REQUIRED')
    for modality, value in ris_dict.items():
        settings = json.loads(value)
        port = settings.get('port')
        if (type(port) is not int or not 1 <= port <= 65535 or port in ports
                or modality.upper() not in ('CT', 'MR', 'US', 'DX', 'CR', 'MG')):
            raise ValueError('DICOM_LISTENER_CONFIG_INVALID')
        ports.add(port)
    if blank_modality and blank_modality not in {key.upper() for key in ris_dict}:
        raise ValueError('URMILA_BLANK_MODALITY_INVALID')


validate_listener_config()


def source_date(value):
    for pattern in ('%Y-%m-%d', '%Y%m%d', '%d/%m/%Y'):
        try:
            return datetime.strptime(str(value or ''), pattern).date()
        except ValueError:
            pass
    return None


def parse_test_date(value):
    if not re.fullmatch(r'\d{4}/\d{2}/\d{2}', value):
        raise ValueError('TEST_DATE_INVALID')
    try:
        return datetime.strptime(value, '%Y/%m/%d').date()
    except ValueError:
        raise ValueError('TEST_DATE_INVALID') from None


def select_query_day(value, test_date=None, now=None):
    """Normal queries fetch today only; a historical scanner query cannot widen it."""
    day = test_date or (now or datetime.now(IST)).astimezone(IST).date()
    value = str(value or '').strip()
    if not value:
        return day
    first, separator, last = value.partition('-')
    def parse_da(text):
        if not re.fullmatch(r'\d{8}', text):
            raise ValueError('DATE_RANGE_INVALID')
        try:
            return datetime.strptime(text, '%Y%m%d').date()
        except ValueError:
            raise ValueError('DATE_RANGE_INVALID') from None
    if not separator:
        return day if parse_da(first) == day else None
    start = parse_da(first) if first else None
    end = parse_da(last) if last else None
    if (start is None and end is None) or (start and end and start > end):
        raise ValueError('DATE_RANGE_INVALID')
    return day if (not start or start <= day) and (not end or day <= end) else None


def patient_age(order, scheduled_date):
    value = order.get('patientAge')
    if not isinstance(value, bool):
        text = str(value or '').strip().upper()
        match = re.fullmatch(r'(\d{1,3})\s*([YMWD])?', text)
        if match:
            return f'{int(match[1]):03d}{match[2] or "Y"}'
        if re.fullmatch(r'(?:\d{1,3}[YMWD])+', text):
            parts = re.findall(r'(\d{1,3})([YMWD])', text)
            for count, unit in parts:
                if int(count):
                    return f'{int(count):03d}{unit}'
            return '000' + parts[0][1]
        try:
            age = float(value)
            if age.is_integer() and 0 <= age <= 999:
                return f'{int(age):03d}Y'
        except (TypeError, ValueError, OverflowError):
            pass
    birth = source_date(order.get('birthDate'))
    if birth and birth <= scheduled_date:
        years = scheduled_date.year - birth.year - ((scheduled_date.month, scheduled_date.day) < (birth.month, birth.day))
        if years <= 999:
            return f'{years:03d}Y'
    return ''


def clean_text(value, maximum=64):
    return ''.join(c if ord(c) >= 32 and c != '\\' else ' ' for c in str(value or ''))[:maximum]


def create_worklist_item(order, modality, scheduled_date):
    order_id = order.get('orderId')
    if (not isinstance(order_id, str) or not order_id or order_id != order_id.strip()
            or not order_id.isascii() or any(ord(c) < 32 or c == '\\' for c in order_id)):
        raise ValueError('ORDER_ID_INVALID')
    if len(order_id) > 16:
        raise ValueError('ORDER_ID_TOO_LONG')
    item = Dataset()
    item.SpecificCharacterSet = 'ISO_IR 192'
    item.AccessionNumber = order_id
    # The supplied API has no patient MRN. Use the investigation ID as an
    # explicit per-order fallback, never merge patients by name or phone.
    item.PatientID = order_id
    item.IssuerOfPatientID = 'URMILA_ORDER'
    item.PatientName = clean_text(order.get('patientName'))
    item.PatientSex = ''
    item.PatientAge = patient_age(order, scheduled_date)
    birth = source_date(order.get('birthDate'))
    item.PatientBirthDate = birth.strftime('%Y%m%d') if birth else ''
    mobile = str(order.get('mobileNumber') or '')
    if len(mobile) <= 16 and all(ord(c) >= 32 and c != '\\' for c in mobile):
        item.PatientTelephoneNumbers = mobile
    doctor = clean_text(order.get('referringDoctorName'))
    item.ReferringPhysicianName = doctor
    item.RequestingPhysician = doctor
    item.InstitutionName = 'Urmila Hospital'
    source_uid = order.get('studyInstanceId')
    if source_uid:
        if (not isinstance(source_uid, str) or len(source_uid) > 64
                or not re.fullmatch(r'[0-9]+(?:\.[0-9]+)+', source_uid)
                or any(len(part) > 1 and part.startswith('0') for part in source_uid.split('.'))):
            raise ValueError('STUDY_UID_INVALID')
        item.StudyInstanceUID = source_uid
    else:
        item.StudyInstanceUID = generate_uid(entropy_srcs=['urmila-worklist-v1', group_id, order_id])
    item.StudyID = order_id
    item.StudyDate = scheduled_date.strftime('%Y%m%d')
    item.StudyDescription = clean_text(order.get('testName'))
    item.RequestedProcedureID = order_id
    item.RequestedProcedureDescription = item.StudyDescription
    item.PlacerOrderNumberImagingServiceRequest = order_id
    step = Dataset()
    step.Modality = modality.upper()
    step.ScheduledStationAETitle = ''
    step.ScheduledProcedureStepID = order_id
    # No schedule timestamp is supplied. A single-day API request establishes
    # the returned service day; do not invent a time or birth date.
    step.ScheduledProcedureStepStartDate = scheduled_date.strftime('%Y%m%d')
    step.ScheduledProcedureStepStartTime = ''
    step.ScheduledProcedureStepDescription = item.StudyDescription
    step.ScheduledPerformingPhysicianName = doctor
    item.ScheduledProcedureStepSequence = [step]
    return item


def normalize_modality(value):
    value = str(value or '').strip().upper()
    return {'MRI': 'MR', 'X-RAY': 'XR'}.get(value, value)


def fetch_day(session, day):
    parameters = {'startDate': day.strftime('%Y/%m/%d'), 'endDate': day.strftime('%Y/%m/%d')}
    started = monotonic()
    log_payload('hims.request', {'method': 'GET', 'url': worklist_url, 'params': parameters, 'body': None})
    try:
        with session.get(worklist_url, params=parameters, timeout=timeout_seconds,
                allow_redirects=False, stream=True) as response:
            healer_helper_logger.info('hims.response status=%s elapsedMs=%.1f', response.status_code, (monotonic() - started) * 1000)
            if response.status_code != 200:
                raise RuntimeError(f'HIMS_HTTP_{response.status_code}')
            if int(response.headers.get('Content-Length', '0')) > MAX_RESPONSE_BYTES:
                raise RuntimeError('HIMS_RESPONSE_TOO_LARGE')
            chunks, size = [], 0
            for chunk in response.iter_content(chunk_size=65536):
                size += len(chunk)
                if size > MAX_RESPONSE_BYTES:
                    raise RuntimeError('HIMS_RESPONSE_TOO_LARGE')
                chunks.append(chunk)
            try:
                payload = json.loads(b''.join(chunks).decode('utf-8-sig'))
            except (ValueError, UnicodeDecodeError):
                raise RuntimeError('HIMS_JSON_INVALID') from None
    except RuntimeError:
        raise
    except Exception:
        # A requests exception can contain an upstream URL. Report a safe code.
        raise RuntimeError('HIMS_CONNECTION_FAILED') from None
    log_payload('hims.response.body', payload)
    try:
        for _ in range(3):
            if not isinstance(payload, str):
                break
            payload = json.loads(payload)
    except (ValueError, TypeError):
        raise RuntimeError('HIMS_JSON_INVALID') from None
    if not isinstance(payload, list) or any(not isinstance(row, dict) or
            not isinstance(row.get('orderId'), str) or not row['orderId'].strip() for row in payload):
        raise RuntimeError('HIMS_RESPONSE_INVALID')
    return payload


def fetch_worklist(day, modality):
    modality = modality.upper()
    items, seen = [], {}
    with create_session() as session:
        rows = fetch_day(session, day)
    healer_helper_logger.info('hims.data_fetched rows=%d modality=%s day=%s', len(rows), modality, day)
    for index, order in enumerate(rows):
        if any(key in order and order[key] is not None and not isinstance(order[key], str)
                for key in ('patientName', 'birthDate', 'mobileNumber', 'referringDoctorName', 'modality', 'testName')):
            raise RuntimeError('HIMS_RESPONSE_INVALID')
        source_modality = normalize_modality(order.get('modality'))
        if not source_modality:
            if not blank_modality:
                raise RuntimeError('URMILA_MODALITY_REQUIRED')
            source_modality = blank_modality
        if not (source_modality == modality or source_modality == 'XR' and modality in ('DX', 'CR')):
            healer_helper_logger.info('worklist.order.filtered row=%d reason=modality_mismatch', index)
            continue
        log_payload('worklist.order', order, row=index)
        try:
            item = create_worklist_item(order, modality, day)
        except ValueError as error:
            raise RuntimeError('HIMS_' + str(error)) from None
        key = str(item.AccessionNumber)
        if key in seen:
            if seen[key] != item:
                raise RuntimeError('HIMS_ORDER_ID_CONFLICT')
            continue
        seen[key] = item
        items.append(item)
        log_payload('worklist.mapped_payload', item)
    healer_helper_logger.info('worklist.fetched modality=%s day=%s orders=%d', modality, day, len(items))
    return items


def has_matching_keys(query):
    """Empty return keys, including nested sequences, do not restrict results."""
    for element in query:
        # Legacy Fuji queries include retired (gggg,0000) group lengths. These
        # describe encoding, not search criteria, including inside sequences.
        if element.tag.element == 0x0000 or element.tag.is_private or element.keyword in ('SpecificCharacterSet', 'QueryRetrieveLevel'):
            continue
        if element.VR == 'SQ':
            if len(element.value) > 1:
                raise ValueError('QUERY_UNSUPPORTED')
            if element.value and has_matching_keys(element.value[0]):
                return True
        elif element.value not in (None, '', b''):
            return True
    return False


def matches_query(query, item):
    for element in query:
        if element.tag.element == 0x0000 or element.tag.is_private or element.keyword in ('SpecificCharacterSet', 'QueryRetrieveLevel'):
            continue
        if element.VR == 'SQ':
            if not element.value:
                continue
            if len(element.value) != 1:
                raise ValueError('QUERY_UNSUPPORTED')
            # Siemens requests optional sequences with empty child return keys.
            # A missing response sequence only excludes an order when the query
            # actually contains a matching value inside that sequence.
            if not has_matching_keys(element.value[0]):
                continue
            sequence = item.get(element.keyword, [])
            if not sequence or not matches_query(element.value[0], sequence[0]):
                return False
        elif element.value not in (None, '', b''):
            if element.keyword not in item:
                raise ValueError('QUERY_UNSUPPORTED')
            actual, pattern = str(item.get(element.keyword, '')), str(element.value)
            if element.VR in ('DA', 'TM') and '-' in pattern:
                low, high = pattern.split('-', 1)
                if not actual or (low and actual < low) or (high and actual > high):
                    return False
            else:
                pattern = ''.join('.*' if c == '*' else '.' if c == '?' else re.escape(c) for c in pattern)
                if not re.fullmatch(pattern, actual, re.I):
                    return False
    return True


def create_worklist_server(modality, port):
    def on_c_find(event):
        token = request_id.set(uuid4().hex)
        started = monotonic()
        sent = 0
        try:
            healer_helper_logger.info('worklist.query.received modality=%s port=%s', modality, port)
            query = event.identifier
            log_payload('worklist.query.payload', query)
            sequence = query.get('ScheduledProcedureStepSequence', [])
            if len(sequence) > 1:
                raise ValueError('QUERY_UNSUPPORTED')
            step = sequence[0] if sequence else Dataset()
            day = select_query_day(step.get('ScheduledProcedureStepStartDate', ''), TEST_DATE)
            healer_helper_logger.info('worklist.query.day day=%s customDate=%s', day, TEST_DATE is not None)
            results = []
            for item in (fetch_worklist(day, modality) if day else []):
                if event.is_cancelled:
                    healer_helper_logger.info('worklist.query.cancelled sent=%s status=0xFE00', sent)
                    yield 0xFE00, None
                    return
                station = str(step.get('ScheduledStationAETitle', ''))
                if '*' not in station and '?' not in station:
                    item.ScheduledProcedureStepSequence[0].ScheduledStationAETitle = station
                if matches_query(query, item):
                    results.append(item)
                    healer_helper_logger.info('worklist.query.matched')
                else:
                    healer_helper_logger.info('worklist.query.filtered reason=query_mismatch')
            healer_helper_logger.info('worklist.query.results count=%d', len(results))
            for item in results:
                if event.is_cancelled:
                    healer_helper_logger.info('worklist.query.cancelled sent=%s status=0xFE00', sent)
                    yield 0xFE00, None
                    return
                log_payload('worklist.response.payload', item, status='0xFF00', index=sent)
                sent += 1
                yield 0xFF00, item
            healer_helper_logger.info('worklist.query.completed sent=%s status=0x0000 elapsedMs=%.1f',
                sent, (monotonic() - started) * 1000)
            yield 0x0000, None
        except ValueError:
            healer_helper_logger.exception('worklist.failed modality=%s errorCode=QUERY_INVALID status=0xA900', modality)
            yield 0xA900, None
        except RuntimeError as error:
            healer_helper_logger.exception('worklist.failed modality=%s errorCode=%s status=0xC000', modality, error)
            yield 0xC000, None
        except Exception:
            healer_helper_logger.exception('worklist.failed modality=%s errorCode=WORKLIST_FAILED status=0xC000', modality)
            yield 0xC000, None
        finally:
            healer_helper_logger.info('worklist.query.finished sent=%s elapsedMs=%.1f', sent, (monotonic() - started) * 1000)
            request_id.reset(token)

    def on_connection(event):
        peer = event.assoc.requestor
        healer_helper_logger.info('dicom.association event=%s modality=%s peer=%s:%s ae=%s',
            event.event.name, modality, peer.address, peer.port, peer.ae_title)

    def on_echo(event):
        healer_helper_logger.info('dicom.echo modality=%s status=0x0000', modality)
        return 0x0000

    ae = AE(ae_title=config.get('dicom', 'ae_title', fallback='URMILA_MWL'))
    ae.require_called_aet = True
    ae.add_supported_context(Verification)
    ae.add_supported_context(ModalityWorklistInformationFind)
    healer_helper_logger.info('worklist.listener.starting modality=%s host=%s port=%s ae=%s',
        modality, config.get('dicom', 'host', fallback='0.0.0.0'), port, ae.ae_title)
    try:
        server = ae.start_server((config.get('dicom', 'host', fallback='0.0.0.0'), int(port)),
            evt_handlers=[(evt.EVT_C_FIND, on_c_find), (evt.EVT_C_ECHO, on_echo),
                *[(event_type, on_connection) for event_type in (
                    evt.EVT_ACCEPTED, evt.EVT_REJECTED, evt.EVT_RELEASED, evt.EVT_ABORTED)]], block=False)
    except OSError as error:
        healer_helper_logger.error('worklist.listen_failed modality=%s port=%s osError=%s',
            modality, port, getattr(error, 'winerror', None) or error.errno)
        raise
    ae_instances[modality] = server
    healer_helper_logger.info('worklist.listening modality=%s port=%s ae=%s', modality, port, ae.ae_title)
    return server


def OnExitApp(*args):
    healer_helper_logger.info('app.stop_requested signal=%s', args[0] if args else 'manual')
    stop_event.set()


def main():
    signal.signal(signal.SIGINT, OnExitApp)
    signal.signal(signal.SIGTERM, OnExitApp)
    try:
        log_payload('app.listeners.configuration', ris_dict)
        for modality, value in ris_dict.items():
            create_worklist_server(modality.upper(), json.loads(value)['port'])
        healer_helper_logger.info('app.ready listeners=%d waiting_for_scanner_queries=true', len(ae_instances))
        stop_event.wait()
    finally:
        healer_helper_logger.info('app.stopping listeners=%d', len(ae_instances))
        for modality, server in ae_instances.items():
            healer_helper_logger.info('worklist.listener.stopping modality=%s', modality)
            for association in server.active_associations:
                association.abort()
            server.shutdown()
            server.server_close()
            healer_helper_logger.info('worklist.listener.stopped modality=%s', modality)
        ae_instances.clear()
        healer_helper_logger.info('app.stopped')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Urmila scanner-triggered worklist; today in India by default.')
    parser.add_argument('--test-date', help='Explicit testing day only, YYYY/MM/DD. Omit for today.')
    parser.add_argument('--fetch-only', action='store_true', help='Fetch JSON once without starting DICOM listeners.')
    args = parser.parse_args()
    if args.test_date:
        try:
            TEST_DATE = parse_test_date(args.test_date)
        except ValueError:
            parser.error('--test-date must be a real YYYY/MM/DD date')
        healer_helper_logger.warning('app.custom_date.enabled day=%s testingOnly=true', TEST_DATE)
    # Our correlated logger records full payloads without duplicate library dumps.
    _config.LOG_REQUEST_IDENTIFIERS = False
    _config.LOG_RESPONSE_IDENTIFIERS = False
    for name in ('pynetdicom', 'pydicom'):
        logger = logging.getLogger(name)
        logger.handlers.clear()
        logger.addHandler(logging.NullHandler())
        logger.propagate = False
    try:
        if args.fetch_only:
            with create_session() as session:
                rows = fetch_day(session, TEST_DATE or datetime.now(IST).date())
            print(json.dumps(rows, ensure_ascii=False, indent=2))
        else:
            main()
    except Exception:
        healer_helper_logger.exception('worklist.stopped errorCode=STARTUP_FAILED')
        raise SystemExit(1)
