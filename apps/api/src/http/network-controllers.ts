import { ArtifactsController } from './artifacts.controller';
import { FirewallController } from './firewall.controller';
import { HardwareController } from './hardware.controller';
import { MikrotikController } from './mikrotik.controller';
import { NetworkController } from './network.controller';
import { VpnController } from './vpn.controller';

/** Phase 5 owner-only controllers (network, firewall, VPN, hardware, MikroTik, downloads). Not part of /v1. */
export const NETWORK_CONTROLLERS = [NetworkController, FirewallController, VpnController, HardwareController, MikrotikController, ArtifactsController];
