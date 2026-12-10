import type { ReactNode } from 'react';
import { Badge } from '../../ui';

function H({ children }: { children: ReactNode }) {
  return <h3 className="mb-2 mt-6 font-medium first:mt-0">{children}</h3>;
}
function Steps({ children }: { children: ReactNode }) {
  return <ol className="list-decimal space-y-2 pl-5 text-sm text-slate-700">{children}</ol>;
}
function Note({ tone = 'info', children }: { tone?: 'info' | 'warn'; children: ReactNode }) {
  return <div className={`my-3 rounded-lg p-3 text-sm ${tone === 'warn' ? 'bg-amber-50 text-amber-900' : 'bg-sky-50 text-sky-900'}`}>{children}</div>;
}
function Item({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="mb-2 rounded-lg border border-slate-200 p-3 text-sm">
      <summary className="cursor-pointer font-medium">{title}</summary>
      <div className="mt-2 text-slate-700">{children}</div>
    </details>
  );
}

/** Owner guide: IVR, AI providers, compliance, translation, troubleshooting. Text only, no server data. */
export function AiIvrGuide() {
  return (
    <div data-testid="guide-ai">
      <H>What you can build</H>
      <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
        <li>
          <strong>IVR</strong>: an automatic menu ("press 1 for sales"). Works with recorded audio only. No AI provider or key is needed.
        </li>
        <li>
          <strong>AI voice agent</strong>: answers by itself, speaks the caller's language, can hand over to a person. Needs a provider key.
        </li>
        <li>
          <strong>Live translation</strong>: two people on one call, each hearing the other in their own language. Needs a provider key.
        </li>
      </ul>

      <H>1. Build an IVR</H>
      <Steps>
        <li>
          Open <a className="text-sky-700 underline" href="#/ivr">IVR</a> and press New flow. Choose the languages the menu speaks. The flow starts with a welcome message and a hang up.
        </li>
        <li>On the Design tab add nodes: a menu, a transfer to an extension, opening hours. Every node needs a place to go next; the checks list tells you what is missing.</li>
        <li>On the Prompts tab give every message audio in each language: upload a WAV file (PCM, up to 120 seconds, 6 MB) or generate speech from the text with an AI provider.</li>
        <li>Run the Simulator with the key presses a caller would make. It uses the saved draft and calls nobody.</li>
        <li>Use Test call to ring one of your own extensions and hear the real flow.</li>
        <li>Publish on the Versions tab. Calls already running keep the old version; you can roll back at any time.</li>
        <li>On the Numbers tab route a number to the flow. A number that already rings an extension needs no further step. A number without an extension needs one SIP apply (the page says so).</li>
      </Steps>
      <Note>
        Digits a caller types (account numbers, PINs) live only in memory during the call. They are never stored, logged or sent to an AI. A caller can never choose a number to dial: transfer targets are fixed
        when you publish. A fixed external number needs a fresh verification and must match the allowed prefixes on the IVR limits dialog.
      </Note>

      <H>2. Connect an AI provider</H>
      <Steps>
        <li>
          Open <a className="text-sky-700 underline" href="#/ai-providers">AI providers</a> and press Add provider. Choose OpenAI, Deepgram, ElevenLabs or Google. The form lists what each can do and where to get the key.
        </li>
        <li>Create an API key in the provider's own console (the form shows the address). Give it only the access this server needs. Set a spending limit in the provider console as well.</li>
        <li>Press Set key and paste it. It is encrypted, never shown again and only sent to that provider. Entering it needs a fresh verification.</li>
        <li>Press Test. A green "Working" means the key is accepted. Deep test also speaks and listens and may cost a little.</li>
        <li>Read and acknowledge the data-processing statement, then switch AI on.</li>
      </Steps>
      <p className="mt-2 text-sm text-slate-700">
        Until a key is entered the provider shows <Badge tone="amber">BLOCKED: no key</Badge>. Nothing is pretended: agents, speech generation, translation and transcription refuse to start and say why.
      </p>

      <H>3. Create an AI agent</H>
      <Steps>
        <li>Open AI agents, create an agent and choose a pipeline: a realtime speech model (lowest delay) or separate speech to text, language model and text to speech.</li>
        <li>Write the instructions and the facts the agent may use. Keep instructions short and specific. The agent can only hand over to a person or end the call; it cannot touch data or payments.</li>
        <li>Write the AI disclosure for every language. It is spoken before any AI audio and cannot be turned off.</li>
        <li>Choose a handover target (an extension is safest) and the limits: longest call, number of turns, calls per day.</li>
        <li>Save, then publish on the Versions tab. Publishing generates the disclosure speech. Route a number to the agent, add an AI agent node to a flow, or start it from a live call.</li>
      </Steps>

      <H>4. Translation</H>
      <Steps>
        <li>Create a translator: set your language, the other party's language (fixed, or detected from a list), and the speech, translation and voice providers.</li>
        <li>Add a glossary for names and product terms (language-model translators only).</li>
        <li>Start it from a live call with exactly two connected legs, or from an IVR transfer node.</li>
      </Steps>
      <Note>
        Each side hears the other side translated, over a quiet copy of the original voice. Speak in short sentences and pause between them: the translation follows each finished sentence, so a pause of about
        half a second gives the best result. The mixed call recording is paused while translation runs; the transcript is kept instead.
      </Note>

      <H>5. Legal and consent</H>
      <Note tone="warn">
        You are responsible for lawful use. Tell callers they speak to an AI (done automatically), obtain recording consent where required, check telemarketing and do-not-call rules before outbound AI calls,
        and set short retention for transcripts. Transcripts and summaries are labelled AI-generated and may contain errors. Opening a transcript needs a fresh verification and is audited.
      </Note>

      <H>Troubleshooting</H>
      <Item title="I hear nothing when I test the IVR">
        Check that every prompt has audio in the call's language (the Prompts tab shows "no audio"). Run the Simulator to see which prompt each step plays. On the server, the audio folder must be readable by
        Asterisk; the Setup Center shows this check.
      </Item>
      <Item title="Keys pressed by the caller are not recognised">
        The trunk or phone must send DTMF as RFC 4733. On the SIP page set the trunk's DTMF mode to rfc4733. In-band tones work only when the audio codec is not compressed.
      </Item>
      <Item title="A number routed to a flow still rings the extension">
        The route is active only for published flows, and (for a number without an extension) after a SIP apply in controlled mode. Look at the State column on the Numbers tab.
      </Item>
      <Item title="Publish says a prompt is missing">The message lists the key and language. Add audio for it on the Prompts tab. A missing audio in a non-default language is only a warning.</Item>
      <Item title="BLOCKED: provider key missing">Open AI providers, set the key, press Test. Publishing an agent and generating speech both need a working key.</Item>
      <Item title="The AI starts but the audio is silent or choppy">
        Run the audio engine self-test on the AI providers page. It checks the audio path inside this server and detects the byte order. Poor results with a good self-test usually mean network delay to the
        provider: look at the delay per turn in AI sessions.
      </Item>
      <Item title="The agent is rejected: all AI sessions are busy">Raise the concurrency limit in the AI settings, or the agent's own "calls at once" limit. Each running session uses CPU on this single server, so raise it step by step.</Item>
      <Item title="The call says it cannot hold, transfer or merge">While an IVR, AI agent or translation controls the call, those buttons are refused. Stop the AI or translation first.</Item>
    </div>
  );
}
