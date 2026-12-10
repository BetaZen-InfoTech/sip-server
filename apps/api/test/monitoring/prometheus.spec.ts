import { escapeLabel, labelsOfKey, renderPrometheus } from '../../src/monitoring/prometheus';

describe('Prometheus rendering', () => {
  it('writes HELP and TYPE once per family, sorted, with escaped labels', () => {
    const text = renderPrometheus({
      g: {
        'service.nginx': 1,
        'service.asterisk': 0,
        'host.cpu_ratio': 0.25,
        'disk.root.free': 1000,
        'net.eth0.rx': 12,
        'calls.end_cause_1h.16': 3,
        'rtp.loss_pct.avg': 2,
        'collector.duration_ms': 250,
        'tls.sip-admin.example.com.expiry_s': 86400,
      },
    });
    expect(text).toBe(
      [
        '# HELP bz_call_end_cause_1h Calls ended in the last hour by Q.850 cause; `sip` is the RFC 3398 equivalent (derived, not an observed SIP response).',
        '# TYPE bz_call_end_cause_1h gauge',
        'bz_call_end_cause_1h{q850="16",sip="200"} 3',
        '# HELP bz_host_cpu_usage_ratio Host CPU busy share between two samples (0..1).',
        '# TYPE bz_host_cpu_usage_ratio gauge',
        'bz_host_cpu_usage_ratio 0.25',
        '# HELP bz_host_disk_free_bytes Filesystem free bytes available to unprivileged users.',
        '# TYPE bz_host_disk_free_bytes gauge',
        'bz_host_disk_free_bytes{mount="/"} 1000',
        '# HELP bz_host_network_receive_bytes_total Bytes received per interface.',
        '# TYPE bz_host_network_receive_bytes_total counter',
        'bz_host_network_receive_bytes_total{iface="eth0"} 12',
        '# HELP bz_metrics_collect_duration_seconds Duration of the last collection pass.',
        '# TYPE bz_metrics_collect_duration_seconds gauge',
        'bz_metrics_collect_duration_seconds 0.25',
        '# HELP bz_rtp_loss_ratio RTP packet loss ratio (0..1) of live legs.',
        '# TYPE bz_rtp_loss_ratio gauge',
        'bz_rtp_loss_ratio{stat="avg"} 0.02',
        '# HELP bz_service_up Managed system service is active (1) or not (0).',
        '# TYPE bz_service_up gauge',
        'bz_service_up{service="asterisk"} 0',
        'bz_service_up{service="nginx"} 1',
        '# HELP bz_tls_cert_expiry_seconds Seconds until the served certificate expires.',
        '# TYPE bz_tls_cert_expiry_seconds gauge',
        'bz_tls_cert_expiry_seconds{host="sip-admin.example.com"} 86400',
        '',
      ].join('\n'),
    );
  });

  it('skips non-finite numbers and unknown keys and renders nothing for an empty snapshot', () => {
    expect(renderPrometheus({ g: { 'host.cpu_ratio': Number.NaN, 'asterisk.channels': Number.POSITIVE_INFINITY, 'weird.key': 1 } })).toBe('');
    expect(renderPrometheus({ g: {} })).toBe('');
  });

  it('never writes an absent source as zero', () => {
    expect(renderPrometheus({ g: { 'asterisk.channels': 0 } })).toContain('bz_asterisk_channels 0');
    expect(renderPrometheus({ g: {} })).not.toContain('bz_asterisk');
  });

  it('escapes backslash, quote and newline in label values', () => {
    expect(escapeLabel('a\\b"c\nd')).toBe('a\\\\b\\"c\\nd');
  });

  it('maps keys to labels', () => {
    expect(labelsOfKey('trunk.jio-main.up')).toEqual({ trunk: 'jio-main' });
    expect(labelsOfKey('disk.recording.total')).toEqual({ mount: '/var/spool/asterisk/recording' });
    expect(labelsOfKey('host.cpu_ratio')).toEqual({});
  });
});
