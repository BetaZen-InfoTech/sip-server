# Documents

The 25 documents required by the master instruction, with their honest status. Runbooks are in [runbooks/](runbooks/README.md); the requirement-to-test table is [TRACEABILITY.md](TRACEABILITY.md). All documents are also readable inside the panel (**Documentation**).

| Document | Subject | Status | File |
|---|---|---|---|
| README.md | Overview | IMPLEMENTED | [README.md](../README.md) |
| ARCHITECTURE.md | Architecture and decisions | IMPLEMENTED | [ARCHITECTURE.md](ARCHITECTURE.md) |
| INSTALLATION.md | Installer | IMPLEMENTED | [INSTALLATION.md](INSTALLATION.md) |
| SERVER_SETUP.md | Server operations, SSH, logging | IMPLEMENTED | [SERVER_SETUP.md](SERVER_SETUP.md) |
| HARDWARE_SETUP.md | Hardware connection guide | IMPLEMENTED | [HARDWARE_SETUP.md](HARDWARE_SETUP.md) |
| NETWORK_CONFIGURATION.md | Network configuration | IMPLEMENTED | [NETWORK_CONFIGURATION.md](NETWORK_CONFIGURATION.md) |
| MIKROTIK_SETUP.md | MikroTik CRS326 and CCR2004 | IMPLEMENTED (no real device was available to check the files) | [MIKROTIK_SETUP.md](MIKROTIK_SETUP.md) |
| VPN_SETUP.md | WireGuard and VPN | IMPLEMENTED | [VPN_SETUP.md](VPN_SETUP.md) |
| DNS_SSL_SETUP.md | DNS and certificates | IMPLEMENTED | [DNS_SSL_SETUP.md](DNS_SSL_SETUP.md) |
| SIP_TRUNK_SETUP.md | SIP trunks | IMPLEMENTED | [SIP_TRUNK_SETUP.md](SIP_TRUNK_SETUP.md) |
| META_WHATSAPP_SETUP.md | Meta WhatsApp | IMPLEMENTED (live use BLOCKED on an eligible Meta account) | [META_WHATSAPP_SETUP.md](META_WHATSAPP_SETUP.md) |
| BIZENLY_INTEGRATION.md | Bizenly (complete integration guide, release 0.9.0) | IMPLEMENTED (no real Bizenly backend: nothing VERIFIED) | [BIZENLY_INTEGRATION.md](BIZENLY_INTEGRATION.md) |
| WAAPI_INTEGRATION.md | WAapi | IMPLEMENTED (backend contract blocked) | [WAAPI_INTEGRATION.md](WAAPI_INTEGRATION.md) |
| AI_INTEGRATION.md | IVR, AI, translation | IMPLEMENTED | [AI_INTEGRATION.md](AI_INTEGRATION.md) |
| MOBILE_CALLING_INTEGRATION.md | Mobile calling | IMPLEMENTED | [MOBILE_CALLING_INTEGRATION.md](MOBILE_CALLING_INTEGRATION.md) |
| API_DOCUMENTATION.md | REST API | IMPLEMENTED | [API_DOCUMENTATION.md](API_DOCUMENTATION.md) |
| WEBHOOK_DOCUMENTATION.md | Webhooks | IMPLEMENTED | [WEBHOOK_DOCUMENTATION.md](WEBHOOK_DOCUMENTATION.md) |
| DATABASE_SCHEMA.md | Database | IMPLEMENTED | [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) |
| SECURITY.md | Security | IMPLEMENTED | [SECURITY.md](SECURITY.md) |
| BACKUP_RESTORE.md | Backup and restore | IMPLEMENTED | [BACKUP_RESTORE.md](BACKUP_RESTORE.md) |
| TROUBLESHOOTING.md | Troubleshooting | IMPLEMENTED | [TROUBLESHOOTING.md](TROUBLESHOOTING.md) |
| TESTING.md | Tests and live checks | IMPLEMENTED | [TESTING.md](TESTING.md) |
| DEPLOYMENT.md | Releases and deployment | IMPLEMENTED | [DEPLOYMENT.md](DEPLOYMENT.md) |
| IMPLEMENTATION_STATUS.md | Requirement tracker | IMPLEMENTED | [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) |
| CHANGELOG.md | Release history | IMPLEMENTED | [CHANGELOG.md](../CHANGELOG.md) |

Other documents in `docs/`: [BIZENLY_UPGRADE_PLAN.md](BIZENLY_UPGRADE_PLAN.md) (the 0.9.0 upgrade plan and the integration requirement coverage matrix), [TRACEABILITY.md](TRACEABILITY.md), [MONITORING.md](MONITORING.md), the 34 runbooks in [runbooks/](runbooks/README.md) and this list. "IMPLEMENTED" for a document means it is written from the code and checked against it; it does not mean the described live step has been run on a real server or provider (see [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md)).
