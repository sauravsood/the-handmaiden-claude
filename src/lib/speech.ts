import { useEffect, useState } from 'react';
import { detectLang, type Lang } from './lang';
import { supabase } from './supabase';
import type { TaskFull } from './types';

/** What the speaker button reads: the task's title and description, in one language. */
interface Spoken { title: string; description: string; lang: Lang }

const KEY = 'handmaiden-tr';
const key = (t: { id: string; version: number }, lang: Lang) => `${KEY}:${t.id}:${t.version}:${lang}`;

function cached(t: TaskFull, lang: Lang): Spoken | null {
  try {
    const v = localStorage.getItem(key(t, lang));
    return v ? (JSON.parse(v) as Spoken) : null;
  } catch { return null; }
}

/** The text to read for a task: as typed, or translated into the worker's language when one is set. */
function original(t: TaskFull): Spoken {
  return { title: t.title, description: t.description, lang: detectLang(`${t.title} ${t.description}`) };
}

/**
 * Fetches translations the phone doesn't have yet and keeps them, so the
 * speaker works straight away (and offline) later. Failures are ignored:
 * the speaker then reads the text as typed.
 */
export async function prefetchTranslations(tasks: TaskFull[], lang: Lang | null | undefined): Promise<void> {
  if (!lang) return;
  const missing = tasks.filter((t) => original(t).lang !== lang && !cached(t, lang));
  for (let i = 0; i < missing.length; i += 40) {
    try {
      const { data: s } = await supabase.auth.getSession();
      const res = await fetch('/api/translate', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${s.session?.access_token}` },
        body: JSON.stringify({ task_ids: missing.slice(i, i + 40).map((t) => t.id), lang }),
      });
      if (!res.ok) return;
      const body = (await res.json()) as { tasks: (Spoken & { id: string; version: number })[] };
      for (const r of body.tasks) {
        try {
          localStorage.setItem(key(r, lang), JSON.stringify({ title: r.title, description: r.description, lang: r.lang }));
        } catch { /* storage full: translate again next time */ }
      }
    } catch { return; }
  }
}

/**
 * Asks the server to translate tasks into their workers' languages right after
 * an admin saves them, so the worker's speaker answers at once. Fire and forget.
 */
export function warmTranslations(taskIds: string[]): void {
  if (taskIds.length === 0) return;
  void (async () => {
    try {
      const { data: s } = await supabase.auth.getSession();
      await fetch('/api/translate', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${s.session?.access_token}` },
        body: JSON.stringify({ task_ids: taskIds.slice(0, 40) }),
        keepalive: true,
      });
    } catch { /* the worker's phone asks again */ }
  })();
}

/** The text to read, if it can be had without the network. */
function spokenNow(t: TaskFull, lang: Lang | null | undefined): Spoken | null {
  if (!lang || original(t).lang === lang) return original(t);
  return cached(t, lang);
}

// --- Speaking --------------------------------------------------------------

const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
// Asking for the voices early makes the phone load them before the first tap.
let voices: SpeechSynthesisVoice[] = synth?.getVoices() ?? [];
synth?.addEventListener?.('voiceschanged', () => { voices = synth.getVoices(); });

const BCP47: Record<Lang, string> = { hi: 'hi-IN', en: 'en-IN' };

/** Best voice for a language: Indian voices first, then any voice of that language. */
function voiceFor(lang: Lang): SpeechSynthesisVoice | undefined {
  const tag = BCP47[lang].toLowerCase();
  const norm = (v: SpeechSynthesisVoice) => v.lang.toLowerCase().replace('_', '-');
  // Voices on the phone itself start at once; online ones can take seconds.
  return voices.find((v) => norm(v) === tag && v.localService)
    ?? voices.find((v) => norm(v) === tag)
    ?? voices.find((v) => norm(v).startsWith(`${lang}-`) || norm(v) === lang);
}

export const canSpeak = Boolean(synth);

/** Which task the speaker is on, and whether its voice has started yet. */
export type SpeakState = { id: string; phase: 'loading' | 'speaking' } | null;
let state: SpeakState = null;
let current: string | null = null;
const listeners = new Set<(s: SpeakState) => void>();
const setCurrent = (id: string | null, phase: 'loading' | 'speaking' = 'loading') => {
  current = id;
  state = id ? { id, phase } : null;
  listeners.forEach((f) => f(state));
};

export function stopSpeaking() {
  synth?.cancel();
  setCurrent(null);
}

/** Reads a task aloud in the worker's language. Tapping again while it plays stops it. */
export async function speakTask(t: TaskFull, lang: Lang | null | undefined): Promise<void> {
  if (!synth) return;
  if (current === t.id) { stopSpeaking(); return; }
  // Cancelling when nothing plays makes some phones (Safari) slow to start or drop the next speech.
  if (synth.speaking || synth.pending) synth.cancel();
  setCurrent(t.id);
  let s = spokenNow(t, lang);
  if (!s) {
    // iPhones only allow speech started by a tap: start it now, speak after the network.
    synth.speak(new SpeechSynthesisUtterance(''));
    await prefetchTranslations([t], lang);
    if (current !== t.id) return; // another button was tapped meanwhile
    s = cached(t, lang!) ?? original(t);
  }
  const text = [s.title, s.description].map((x) => x.trim()).filter(Boolean).join('. ');
  const u = new SpeechSynthesisUtterance(text);
  u.lang = BCP47[s.lang];
  const v = voiceFor(s.lang);
  if (v) u.voice = v;
  u.rate = 0.9;
  // The button shows a loader from the tap until the voice actually starts.
  u.onstart = () => { if (current === t.id) setCurrent(t.id, 'speaking'); };
  u.onend = u.onerror = () => { if (current === t.id) setCurrent(null); };
  synth.speak(u);
}

/** Whether this task is loading its voice, being read aloud, or neither. */
export function useSpeaking(taskId: string): 'loading' | 'speaking' | null {
  const [s, setS] = useState(state);
  useEffect(() => {
    listeners.add(setS);
    return () => { listeners.delete(setS); };
  }, []);
  return s?.id === taskId ? s.phase : null;
}
