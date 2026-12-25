export const PRACTICE_SETUP_HIGHLIGHT_CLASS = "is-setup-highlighted";
export const PRACTICE_SETUP_HIGHLIGHT_MS = 1700;

export interface PracticeSetupFocusTargets {
  form: {
    scrollIntoView: (options?: ScrollIntoViewOptions) => void;
    classList: {
      add: (...tokens: string[]) => void;
      remove: (...tokens: string[]) => void;
    };
  };
  heading: {
    focus: (options?: FocusOptions) => void;
  };
}

export interface PracticeSetupFocusOptions {
  reducedMotion: boolean;
  durationMs?: number;
  schedule?: (fn: () => void, ms: number) => number;
  cancel?: (id: number) => void;
}

export function createPracticeSetupFocusController() {
  let highlightTimer: number | null = null;

  function clear(
    form?: PracticeSetupFocusTargets["form"] | null,
    cancel: (id: number) => void = (id) => window.clearTimeout(id),
  ) {
    if (highlightTimer !== null) {
      cancel(highlightTimer);
      highlightTimer = null;
    }
    form?.classList.remove(PRACTICE_SETUP_HIGHLIGHT_CLASS);
  }

  function apply(
    targets: PracticeSetupFocusTargets,
    options: PracticeSetupFocusOptions,
  ) {
    const durationMs = options.durationMs ?? PRACTICE_SETUP_HIGHLIGHT_MS;
    const schedule = options.schedule ?? ((fn, ms) => window.setTimeout(fn, ms));
    const cancel = options.cancel ?? ((id) => window.clearTimeout(id));

    clear(targets.form, cancel);
    targets.form.scrollIntoView({
      behavior: options.reducedMotion ? "auto" : "smooth",
      block: "start",
    });
    targets.heading.focus({ preventScroll: true });
    targets.form.classList.add(PRACTICE_SETUP_HIGHLIGHT_CLASS);
    highlightTimer = schedule(() => {
      highlightTimer = null;
      targets.form.classList.remove(PRACTICE_SETUP_HIGHLIGHT_CLASS);
    }, durationMs);
  }

  return { apply, clear };
}
