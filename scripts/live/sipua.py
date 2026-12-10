#!/usr/bin/env python3
"""SIP UDP user agent for the Phase 7 live test (stdlib only).
usage (TPW=<password> in env):
  sipua.py uas  <user> <max_seconds>                 register, answer one call, exchange RTP until BYE
  sipua.py call <user> <exten> <seconds>             call exten, exchange RTP for <seconds>, hang up
  sipua.py fail <user> <exten>                       call exten and expect a final failure (prints the code)
Prints key=value lines; exit 0 on the expected outcome."""
import hashlib, os, random, re, socket, sys, threading, time

HOST, PORT = '127.0.0.1', 5060
mode, user = sys.argv[1], sys.argv[2]
pw = os.environ['TPW']
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
s.bind(('127.0.0.1', 0)); s.settimeout(1)
lport = s.getsockname()[1]
ftag = '%x' % random.getrandbits(32)
rtp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); rtp.bind(('127.0.0.1', 0)); rtp.settimeout(0.02)
rport = rtp.getsockname()[1]
SDP = (f'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=bz\r\nc=IN IP4 127.0.0.1\r\nt=0 0\r\n'
       f'm=audio {rport} RTP/AVP 8\r\na=rtpmap:8 PCMA/8000\r\na=sendrecv\r\n')
recv_times = []
stop_rtp = threading.Event()


def out(**kw):
    for k, v in kw.items():
        print(f'{k}={v}', flush=True)


def md5(x): return hashlib.md5(x.encode()).hexdigest()
def br(): return 'z9hG4bK%x' % random.getrandbits(48)


def hdr(data, name):
    m = re.search(rf'(?im)^{name}:\s*(.*)$', data)
    return m.group(1).strip() if m else ''


def req(method, ruri, to_uri, callid, cseq, totag='', extra='', body=''):
    return (f'{method} {ruri} SIP/2.0\r\nVia: SIP/2.0/UDP 127.0.0.1:{lport};branch={br()};rport\r\n'
            f'Max-Forwards: 70\r\nFrom: <sip:{user}@{HOST}>;tag={ftag}\r\n'
            f'To: <{to_uri}>{";tag=" + totag if totag else ""}\r\nCall-ID: {callid}\r\nCSeq: {cseq} {method}\r\n'
            f'Contact: <sip:{user}@127.0.0.1:{lport}>\r\nUser-Agent: bz-live-test\r\n'
            f'{extra}Content-Length: {len(body)}\r\n\r\n{body}').encode()


def resp(data, code, reason, totag='', extra='', body=''):
    vias = ''.join(f'{l.rstrip()}\r\n' for l in re.findall(r'(?im)^Via:.*$', data))
    to = hdr(data, 'To')
    if totag and ';tag=' not in to:
        to += f';tag={totag}'
    return (f'SIP/2.0 {code} {reason}\r\n{vias}From: {hdr(data, "From")}\r\nTo: {to}\r\n'
            f'Call-ID: {hdr(data, "Call-ID")}\r\nCSeq: {hdr(data, "CSeq")}\r\n'
            f'Contact: <sip:{user}@127.0.0.1:{lport}>\r\n{extra}Content-Length: {len(body)}\r\n\r\n{body}').encode()


def send(m, to=(HOST, PORT)): s.sendto(m, to)


def recv():
    try:
        d, a = s.recvfrom(65535)
        return d.decode(errors='replace'), a
    except socket.timeout:
        return None, None


def authz(data, method, uri):
    ch = hdr(data, 'WWW-Authenticate') or hdr(data, 'Proxy-Authenticate')
    p = dict(re.findall(r'(\w+)="?([^",]+)"?', ch))
    ha1, ha2 = md5(f'{user}:{p["realm"]}:{pw}'), md5(f'{method}:{uri}')
    nc, cn = '00000001', '%x' % random.getrandbits(32)
    if 'qop' in p:
        r, q = md5(f'{ha1}:{p["nonce"]}:{nc}:{cn}:auth:{ha2}'), f', qop=auth, nc={nc}, cnonce="{cn}"'
    else:
        r, q = md5(f'{ha1}:{p["nonce"]}:{ha2}'), ''
    op = f', opaque="{p["opaque"]}"' if 'opaque' in p else ''
    name = 'Proxy-Authorization' if hdr(data, 'Proxy-Authenticate') else 'Authorization'
    return f'{name}: Digest username="{user}", realm="{p["realm"]}", nonce="{p["nonce"]}", uri="{uri}", response="{r}", algorithm=MD5{q}{op}\r\n'


def totag(data):
    m = re.search(r'(?im)^To:.*;tag=([^;\s]+)', data)
    return m.group(1) if m else ''


def final(method, callid, deadline):
    """Responses for this method until a final one; answers OPTIONS meanwhile."""
    while time.time() < deadline:
        data, addr = recv()
        if not data:
            continue
        if not data.startswith('SIP/2.0'):
            if data.startswith('OPTIONS'):
                send(resp(data, 200, 'OK'), addr)
            continue
        if hdr(data, 'Call-ID') != callid or f' {method}' not in hdr(data, 'CSeq'):
            continue
        code = int(data.split(' ', 2)[1])
        if code >= 200:
            return code, data
    return 0, ''


def rtp_loop(dest):
    seq, ts, ssrc = random.randint(0, 1000), 0, random.getrandbits(32)
    nxt = time.time()
    while not stop_rtp.is_set():
        pkt = bytes([0x80, 8]) + seq.to_bytes(2, 'big') + ts.to_bytes(4, 'big') + ssrc.to_bytes(4, 'big') + b'\xd5' * 160
        try:
            rtp.sendto(pkt, dest)
        except OSError:
            pass
        seq, ts, nxt = (seq + 1) & 0xffff, ts + 160, nxt + 0.02
        while time.time() < nxt:
            try:
                d, _ = rtp.recvfrom(2048)
                if len(d) >= 12:
                    recv_times.append(time.time())
            except socket.timeout:
                pass


def media_dest(data):
    body = data.split('\r\n\r\n', 1)[1]
    return re.search(r'(?m)^c=IN IP4 (\S+)', body).group(1), int(re.search(r'(?m)^m=audio (\d+)', body).group(1))


def register():
    callid = '%x@bz-live-reg' % random.getrandbits(64)
    uri, to = f'sip:{HOST}', f'sip:{user}@{HOST}'
    send(req('REGISTER', uri, to, callid, 1, extra='Expires: 600\r\n'))
    code, data = final('REGISTER', callid, time.time() + 5)
    if code == 401:
        send(req('REGISTER', uri, to, callid, 2, extra='Expires: 600\r\n' + authz(data, 'REGISTER', uri)))
        code, data = final('REGISTER', callid, time.time() + 5)
    return code


def stats():
    now = time.time()
    return len(recv_times), sum(1 for t in recv_times if t > now - 5)


if mode == 'uas':
    limit = time.time() + float(sys.argv[3])
    code = register()
    out(register=code)
    if code != 200:
        sys.exit(1)
    mytag, answered, invites, th = '%x' % random.getrandbits(32), False, 0, None
    while time.time() < limit:
        data, addr = recv()
        if not data or data.startswith('SIP/2.0'):
            continue
        method = data.split(' ', 1)[0]
        if method == 'OPTIONS':
            send(resp(data, 200, 'OK'), addr)
        elif method == 'INVITE':
            invites += 1
            if not answered:
                send(resp(data, 180, 'Ringing', mytag), addr)
                time.sleep(0.3)
                dest = media_dest(data)
            send(resp(data, 200, 'OK', mytag, 'Content-Type: application/sdp\r\n', SDP), addr)
            out(invite_from=re.sub(r'[^\w@.:+<>-]', '', hdr(data, 'From'))[:60])
        elif method == 'ACK' and not answered:
            answered = True
            th = threading.Thread(target=rtp_loop, args=(dest,), daemon=True); th.start()
            out(answered=1)
        elif method == 'BYE':
            send(resp(data, 200, 'OK'), addr)
            got, last5 = stats()
            stop_rtp.set()
            out(bye=1, rtp_received=got, rtp_last5s=last5, invites=invites)
            sys.exit(0 if got > 20 else 1)
        elif method == 'CANCEL':
            send(resp(data, 200, 'OK'), addr)
            out(cancelled=1); sys.exit(1)
    stop_rtp.set()
    out(timeout=1, answered=int(answered), rtp_received=len(recv_times))
    sys.exit(1)

# caller
exten = sys.argv[3]
uri = f'sip:{exten}@{HOST}'
callid = '%x@bz-live-call' % random.getrandbits(64)
ct = 'Content-Type: application/sdp\r\n'
send(req('INVITE', uri, uri, callid, 1, extra=ct, body=SDP))
code, data = final('INVITE', callid, time.time() + 40)
if code in (401, 407):
    send(req('ACK', uri, uri, callid, 1, totag=totag(data)))
    send(req('INVITE', uri, uri, callid, 2, extra=ct + authz(data, 'INVITE', uri), body=SDP))
    code, data = final('INVITE', callid, time.time() + 40)
out(invite=code, reason=(data.splitlines()[0][12:] if data else 'timeout'))
if mode == 'fail':
    if code >= 300:
        send(req('ACK', uri, uri, callid, 2, totag=totag(data)))
    sys.exit(0 if code >= 300 else 1)
if code != 200:
    sys.exit(1)
tt = totag(data)
remote = re.search(r'<([^>]+)>', hdr(data, 'Contact')).group(1)
send(req('ACK', remote, uri, callid, 2, totag=tt))
th = threading.Thread(target=rtp_loop, args=(media_dest(data),), daemon=True); th.start()
end = time.time() + float(sys.argv[4])
while time.time() < end:
    d, a = recv()
    if d and d.startswith('BYE'):
        send(resp(d, 200, 'OK'), a)
        got, last5 = stats(); stop_rtp.set()
        out(remote_bye=1, rtp_received=got, rtp_last5s=last5)
        sys.exit(1)
    if d and d.startswith('INVITE'):  # re-INVITE inside the dialog
        send(resp(d, 200, 'OK', '', ct, SDP), a)
got, last5 = stats()
stop_rtp.set()
send(req('BYE', remote, uri, callid, 3, totag=tt))
bc, _ = final('BYE', callid, time.time() + 5)
out(rtp_received=got, rtp_last5s=last5, bye=bc)
sys.exit(0 if got > 20 and last5 > 20 and bc == 200 else 1)
