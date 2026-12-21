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
request_id = ContextVar('jeevandan_worklist_request_id', default='-')


class RequestContextFilter(logging.Filter):
    def filter(self, record):
        record.request_id = request_id.get()
        return True


healer_helper_logger = logging.getLogger('jeevandan.worklist')
healer_helper_logger.setLevel(logging.INFO)
healer_helper_logger.propagate = False
if not healer_helper_logger.handlers:
    formatter = logging.Formatter('%(asctime)s %(levelname)s thread=%(threadName)s requestId=%(request_id)s %(message)s')
    handlers = [TimedRotatingFileHandler(os.path.join(ROOT_DIR, 'jeevandan-worklist.log'),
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
    base_url = config.get('jeevandan', 'base_url').rstrip('/')
    if base_url != 'https://api.jeevandanhealth.org/api/v1':
        raise ValueError('JEEVANDAN_BASE_URL_INVALID')
    group_id = config.get('jeevandan', 'group_id')
    if not re.fullmatch(r'[1-9]\d*', group_id):
        raise ValueError('JEEVANDAN_GROUP_ID_INVALID')

    simulation_url = config.get('jeevandan', 'simulation_url', fallback='').rstrip('/')
    if simulation_url:
        url = urlsplit(simulation_url)
        if (url.scheme != 'http' or url.hostname != '127.0.0.1' or not url.port
                or url.path not in ('/api/v1', '/jeevandan_hims/api/v1')
                or url.username or url.password or url.query or url.fragment):
            raise ValueError('JEEVANDAN_SIMULATION_URL_INVALID')
    worklist_url = (simulation_url or base_url) + '/worklist'

    api_token = os.environ.get(config.get('jeevandan', 'token_env', fallback='HIMS_JEEVANDAN_API_TOKEN'), '')
    if not api_token:
        filename = config.get('jeevandan', 'token_file', fallback='api-token.txt')
        path = os.path.join(ROOT_DIR, filename) if filename else ''
        if path and os.path.exists(path):
            if not os.path.isfile(path):
                raise ValueError('JEEVANDAN_TOKEN_FILE_INVALID')
            with open(path, encoding='utf-8-sig') as handle:
                api_token = handle.read().strip()
    if api_token and not re.fullmatch(r'[A-Za-z0-9._~+/-]+=*', api_token):
        raise ValueError('JEEVANDAN_TOKEN_INVALID')

    timeout_seconds = config.getfloat('jeevandan', 'timeout_seconds', fallback=20)
    if not 1 <= timeout_seconds <= 60:
        raise ValueError('JEEVANDAN_TIMEOUT_INVALID')
    log_payloads = config.getboolean('logging', 'log_payloads', fallback=False)
except Exception as error:
    code = str(error) if isinstance(error, ValueError) and re.fullmatch(r'[A-Z][A-Z0-9_]+', str(error)) else 'JEEVANDAN_CONFIG_INVALID'
    healer_helper_logger.error('app.config.failed errorCode=%s', code)
    raise SystemExit(1) from None


def log_payload(event, payload, **details):
    if not log_payloads:
        return
    try:
        value = payload.to_json_dict() if hasattr(payload, 'to_json_dict') else payload
        serialized = json.dumps(value, ensure_ascii=False, default=str)
        if api_token:
            serialized = serialized.replace(api_token, '[REDACTED]')
        healer_helper_logger.info('%s details=%s payload=%s', event,
            json.dumps(details, ensure_ascii=False, default=str), serialized)
    except Exception:
        healer_helper_logger.warning('%s.serialization_failed', event)


def create_session():
    # Each scanner query owns its session. Never change global TLS or proxy
    # behavior, or carry credentials to another hospital/redirect target.
    session = requests.Session()
    session.trust_env = False
    session.verify = True
    retries = Retry(total=2, backoff_factor=0.25, status_forcelist=[429, 500, 502, 503, 504],
        allowed_methods=['GET'], raise_on_status=False, respect_retry_after_header=False)
    session.mount(simulation_url or base_url, HTTPAdapter(max_retries=retries))
    session.headers.update({'Accept': 'application/json', 'Authorization': 'Bearer ' + api_token})
    return session


healer_helper_logger.info('app.start pid=%s frozen=%s root=%s', os.getpid(), getattr(sys, 'frozen', False), ROOT_DIR)
healer_helper_logger.info('app.config.loaded center=jeevandan groupId=%s tlsVerify=true tokenConfigured=%s simulation=%s payloadLogs=%s',
    group_id, bool(api_token), bool(simulation_url), log_payloads)
if not api_token:
    healer_helper_logger.warning('app.credentials.missing errorCode=JEEVANDAN_TOKEN_REQUIRED no_hims_requests_until_configured=true')
