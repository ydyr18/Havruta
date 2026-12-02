// Central place for things you may want to tweak / compare.
// The model can be overridden without a rebuild: add ?model=<name> to the URL
// (it is remembered in localStorage), or ?model=default to reset.

// 2.5 native-audio Live models are only available to accounts that used them before; new keys use 3.8 Live.
// To compare: ?model=gemini-2.5-flash-native-audio-preview-12-2025
export const DEFAULT_MODEL = 'gemini-3.8-live';

export const CONFIG = {
  /** Live API model name. */
  model: resolveModel(),
  /** Prebuilt voice. Male: Charon, Orus, Fenrir, Puck, Iapetus, Algenib. Female: Kore, Aoede, Zephyr, Leda. Override with ?voice=Name */
  voice: resolveParam('voice', 'Charon'),
  /** Name of the havruta partner (also used in prompt.md as {{NAME}}). */
  partnerName: 'נתן',
  /** Minutes before the end at which the agent is told to warn. */
  warnMinutesBeforeEnd: 5,
  /** Context window compression: start compressing at this many tokens, slide down to target. */
  compressionTriggerTokens: 100_000,
  compressionTargetTokens: 60_000,
  /** Sefaria versions. */
  sefaria: {
    gemaraVersion: 'William Davidson Edition - Vocalized Aramaic',
  },
};

function resolveParam(name: string, fallback: string): string {
  const key = `havruta.${name}`;
  const url = new URLSearchParams(location.search).get(name);
  try {
    if (url === 'default') localStorage.removeItem(key);
    else if (url) localStorage.setItem(key, url);
    return localStorage.getItem(key) || fallback;
  } catch {
    return url && url !== 'default' ? url : fallback;
  }
}

function resolveModel(): string {
  return resolveParam('model', DEFAULT_MODEL);
}
