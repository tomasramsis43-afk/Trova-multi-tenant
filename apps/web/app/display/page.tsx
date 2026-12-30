'use client';

// The waiting-room screen. Opened by its link alone; the secret is after # in the address.
// It only ever receives ticket numbers, doctor names and rooms.

import { useEffect, useRef, useState } from 'react';

interface Screen {
  calls: { id: string; ticket: number; doctor: string; room: string | null }[];
  waiting: { doctor: string; room: string | null; count: number }[];
}

const EVERY = 6000;

function chime(audio: AudioContext) {
  [880, 1175].forEach((hz, i) => {
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    const at = audio.currentTime + i * 0.35;
    tone.frequency.value = hz;
    volume.gain.setValueAtTime(0.3, at);
    volume.gain.exponentialRampToValueAtTime(0.001, at + 0.5);
    tone.connect(volume).connect(audio.destination);
    tone.start(at);
    tone.stop(at + 0.5);
  });
}

function say(text: string) {
  if (!('speechSynthesis' in window)) return;
  const words = new SpeechSynthesisUtterance(text);
  words.lang = 'ar-SA';
  words.rate = 0.9;
  window.speechSynthesis.speak(words);
}

export default function DisplayPage() {
  const [screen, setScreen] = useState<Screen | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'offline' | 'gone'>('loading');
  const [sound, setSound] = useState(false);
  const audio = useRef<AudioContext | null>(null);
  // Undefined until the first answer, so opening the page announces nothing.
  const heard = useRef<Set<string> | undefined>(undefined);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    let busy = false;
    async function poll() {
      clearTimeout(timer);
      if (stopped || busy || document.hidden) return;
      busy = true;
      let next: 'ok' | 'offline' | 'gone' = 'offline';
      try {
        const res = await fetch('/v1/public/queue-display', {
          headers: { 'x-display-token': window.location.hash.slice(1) },
          cache: 'no-store',
          credentials: 'omit',
          signal: AbortSignal.timeout(10_000),
        });
        if (res.ok) {
          const data = (await res.json()) as Screen;
          if (!stopped) setScreen(data);
          next = 'ok';
        } else if (res.status === 404) next = 'gone';
      } catch {
        // offline
      }
      busy = false;
      if (stopped) return;
      setState(next);
      if (next === 'gone') setScreen(null);
      // A revoked link is asked about rarely: it does not come back.
      timer = setTimeout(() => void poll(), next === 'gone' ? 60_000 : EVERY);
    }
    const again = () => void poll();
    document.addEventListener('visibilitychange', again);
    window.addEventListener('hashchange', again);
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('hashchange', again);
    };
  }, []);

  const [latest, ...before] = screen?.calls ?? [];

  useEffect(() => {
    if (!screen) return;
    const known = heard.current;
    heard.current = new Set([...(known ?? []), ...screen.calls.map((c) => c.id)]);
    if (!known || !sound) return;
    // Every call not heard yet, oldest first: two doctors may call within one poll.
    const fresh = screen.calls.filter((c) => !known.has(c.id)).reverse();
    if (!fresh.length) return;
    if (audio.current) chime(audio.current);
    for (const c of fresh) say(`رقم ${c.ticket}، ${c.room ?? c.doctor}`);
  }, [screen, sound]);

  function enableSound() {
    if ('AudioContext' in window) {
      audio.current = new AudioContext();
      chime(audio.current);
    }
    say('تم تشغيل الصوت');
    setSound(true);
  }

  if (state === 'gone') {
    return (
      <main className="qd qd-message" role="alert">
        <h1>رابط هذه الشاشة لم يعد يعمل</h1>
        <p>اطلب من إدارة المنشأة رابطًا جديدًا من إعداد العيادة.</p>
      </main>
    );
  }
  return (
    <main className="qd">
      <header className="qd-top">
        <h1>شاشة النداء</h1>
        {state === 'offline' && (
          <p className="qd-offline" role="alert">
            انقطع الاتصال. نعيد المحاولة، وقد تكون الأرقام قديمة.
          </p>
        )}
        {!sound && (
          <button type="button" className="qd-sound" onClick={enableSound}>
            تشغيل الصوت
          </button>
        )}
      </header>
      {!screen ? (
        <p className="qd-message">جارٍ التحميل</p>
      ) : (
        <div className="qd-body">
          <section className="qd-now" aria-live="assertive" aria-label="النداء الحالي">
            {latest ? (
              <div key={latest.id} className="qd-latest">
                <span>رقم</span>
                <b>{latest.ticket}</b>
                {latest.room && <strong>{latest.room}</strong>}
                <span>{latest.doctor}</span>
              </div>
            ) : (
              <p>لم يبدأ النداء بعد</p>
            )}
          </section>
          <aside className="qd-side">
            {before.length > 0 && (
              <section>
                <h2>النداءات السابقة</h2>
                <ul>
                  {before.map((c) => (
                    <li key={c.id}>
                      <b>{c.ticket}</b>
                      <span>{[c.room, c.doctor].filter(Boolean).join(' · ')}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <section>
              <h2>المنتظرون</h2>
              {screen.waiting.length ? (
                <ul>
                  {screen.waiting.map((w) => (
                    <li key={w.doctor}>
                      <b>{w.count}</b>
                      <span>{[w.doctor, w.room].filter(Boolean).join(' · ')}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>لا يوجد منتظرون</p>
              )}
            </section>
          </aside>
        </div>
      )}
    </main>
  );
}
