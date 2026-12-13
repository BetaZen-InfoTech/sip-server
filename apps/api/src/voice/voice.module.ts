import type { AiModule } from '../ai/contracts';
import type { Store } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import type { SecretVault } from '../security/secret-vault';
import type { SafePostOptions } from '../apps/safe-https';
import type { CallRuntime } from '../telephony/call-runtime';
import type { SipService } from '../telephony/sip.service';
import { DidRoutesService } from './did-routes.service';
import { IvrService } from './ivr.service';
import { IvrTasksService } from './ivr-tasks.service';
import { VoiceOrchestrator } from './orchestrator';
import { PromptService } from './prompt.service';

export interface VoiceModuleDeps {
  store: Store;
  audit: AuditLog;
  now: () => Date;
  promptsDir: string;
  sip: Pick<SipService, 'hasPendingChanges'>;
  runtime: CallRuntime;
  /** API tool nodes read the signing secret of the application's webhook endpoint from here. Without it a tool node fails (onFailure). */
  vault?: SecretVault;
  /** Tests only: loopback receiver with a private CA. */
  toolTesting?: SafePostOptions['testing'];
  log: (level: 'warn' | 'error', msg: string) => void;
}

export interface VoiceModule {
  ivr: IvrService;
  tasks: IvrTasksService | null;
  prompts: PromptService;
  didRoutes: DidRoutesService;
  orchestrator: VoiceOrchestrator;
  host: VoiceOrchestrator['host'];
  /** Connects the AI module (modes and speech synthesis) once it has been built. */
  useAi(ai: AiModule): void;
  start(): void;
  stop(): void;
}

/** Phase 10 voice control: IVR flows, prompts, DID routes and the orchestrator that drives the call modes. */
export function createVoiceModule(deps: VoiceModuleDeps): VoiceModule {
  const { store, audit, now, log } = deps;
  const prompts = new PromptService(store, audit, now, deps.promptsDir, log);
  const ivr = new IvrService(store, audit, now, prompts);
  const didRoutes = new DidRoutesService(store, audit, now, () => deps.sip.hasPendingChanges(), log);
  const orchestrator = new VoiceOrchestrator(store, audit, now, ivr, prompts, didRoutes, log);
  orchestrator.attachRuntime(deps.runtime);
  const tasks = deps.vault ? new IvrTasksService(store, deps.vault, audit, now, deps.toolTesting) : null;
  if (tasks) orchestrator.useTasks(tasks);
  return {
    ivr,
    tasks,
    prompts,
    didRoutes,
    orchestrator,
    host: orchestrator.host,
    useAi(ai) {
      orchestrator.useAi(ai);
      prompts.useSynthesizer((req, actor) => ai.synthesize(req, actor));
    },
    start() {
      prompts.start();
    },
    stop() {
      prompts.stop();
    },
  };
}
