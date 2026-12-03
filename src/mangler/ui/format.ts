/** Readouts shared by the mangler's panels. */

export const formatMs = (ms: number) =>
    ms >= 1000 ? `${(ms / 1000).toFixed(ms >= 10000 ? 0 : 1)} s` : `${Math.round(ms)} ms`;

/** Rounded to the whole second first, so 119.6 s reads 2:00, not 1:60. */
export const formatSeconds = (s: number) => {
    if (s < 59.95) return `${s.toFixed(1)} s`;
    const whole = Math.round(s);
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

export const formatDb = (db: number) => `${db > 0 ? '+' : ''}${db.toFixed(db % 1 ? 1 : 0)} dB`;

export const formatSt = (st: number) => `${st > 0 ? '+' : ''}${st.toFixed(Math.abs(st) < 10 ? 1 : 0)} st`;
