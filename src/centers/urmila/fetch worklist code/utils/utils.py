"""Isolated Urmila configuration, HTTP sessions and correlated rotating logs."""
import configparser
from contextvars import ContextVar
import json
import logging
from logging.handlers import TimedRotatingFileHandler
import os
import re
import sys
from urllib.parse import urlsplit

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

ROOT_DIR = os.path.dirname(sys.executable) if getattr(sys, 'frozen', False) else os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
request_id = ContextVar('urmila_worklist_request_id', default='-')


class RequestContextFilter(logging.Filter):
    def filter(self, record):
        record.request_id = request_id.get()
        return True


healer_helper_logger = logging.getLogger('urmila.worklist')
healer_helper_logger.setLevel(logging.INFO)
healer_helper_logger.propagate = False
if not healer_helper_logger.handlers:
    formatter = logging.Formatter('%(asctime)s %(levelname)s thread=%(threadName)s requestId=%(request_id)s %(message)s')
    handlers = [TimedRotatingFileHandler(os.path.join(ROOT_DIR, 'urmila-worklist.log'),
        when='midnight', backupCount=5, encoding='utf-8')]
    if sys.stderr is not None:
        handlers.append(logging.StreamHandler())
    for handler in handlers:
        handler.setFormatter(formatter)
        handler.addFilter(RequestContextFilter())
        healer_helper_logger.addHandler(handler)


def load_config():
    configuration = configparser.ConfigParser(interpolation=None)
    with open(os.path.join(ROOT_DIR, 'config.txt'), encoding='utf-8-sig') as handle:
        configuration.read_file(handle)
    return configuration


try:
    config = load_config()
    base_url = config.get('urmila', 'base_url').rstrip('/')
    if base_url != 'https://rdinterface.umhraipur.com/api/v1':
        raise ValueError('URMILA_BASE_URL_INVALID')
    group_id = config.get('urmila', 'group_id')
    if not re.fullmatch(r'[1-9]\d*', group_id):
        raise ValueError('URMILA_GROUP_ID_INVALID')
    simulation_url = config.get('urmila', 'simulation_url', fallback='').rstrip('/')
    if simulation_url:
        url = urlsplit(simulation_url)
        if (os.environ.get('URMILA_WORKLIST_TEST_MODE') != '1'
                or url.scheme != 'http' or url.hostname != '127.0.0.1' or not url.port
                or url.path not in ('/api/v1', '/urmila_hims/api/v1')
                or url.username or url.password or url.query or url.fragment):
            raise ValueError('URMILA_SIMULATION_URL_INVALID')
    worklist_url = (simulation_url or base_url) + '/worklist'
    timeout_seconds = config.getfloat('urmila', 'timeout_seconds', fallback=20)
    if not 1 <= timeout_seconds <= 60:
        raise ValueError('URMILA_TIMEOUT_INVALID')
    blank_modality = config.get('urmila', 'blank_modality', fallback='').strip().upper()
    log_payloads = config.getboolean('logging', 'log_payloads', fallback=False)
except Exception as error:
    code = str(error) if isinstance(error, ValueError) and re.fullmatch(r'[A-Z][A-Z0-9_]+', str(error)) else 'URMILA_CONFIG_INVALID'
    healer_helper_logger.error('app.config.failed errorCode=%s', code)
    raise SystemExit(1) from None


def log_payload(event, payload, **details):
    if not log_payloads:
        return
    try:
        value = payload.to_json_dict() if hasattr(payload, 'to_json_dict') else payload
        healer_helper_logger.info('%s details=%s payload=%s', event,
            json.dumps(details, ensure_ascii=False, default=str), json.dumps(value, ensure_ascii=False, default=str))
    except Exception:
        healer_helper_logger.warning('%s.serialization_failed', event)


def create_session():
    session = requests.Session()
    session.trust_env = False
    session.verify = True
    retries = Retry(total=2, backoff_factor=0.25, status_forcelist=[429, 500, 502, 503, 504],
        allowed_methods=['GET'], raise_on_status=False, respect_retry_after_header=False)
    session.mount(simulation_url or base_url, HTTPAdapter(max_retries=retries))
    # The supplied successful Urmila request has no API key or Bearer token.
    session.headers.update({'Accept': 'application/json'})
    return session


healer_helper_logger.info('app.start pid=%s frozen=%s', os.getpid(), getattr(sys, 'frozen', False))
healer_helper_logger.info('app.config.loaded center=urmila groupId=%s tlsVerify=true simulation=%s payloadLogs=%s',
    group_id, bool(simulation_url), log_payloads)
