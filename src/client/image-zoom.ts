export const ZOOMABLE_EXPLANATION_IMAGE_SELECTOR =
  ".explanation img, .choice-explanation-figure img, .explanation-diagram-image";

const DIALOG_ID = "image-zoom-dialog";
let activeTrigger: HTMLElement | null = null;

function ensureImageZoomDialog(): HTMLDialogElement {
  const existing = document.getElementById(DIALOG_ID);
  if (existing instanceof HTMLDialogElement) return existing;

  const dialog = document.createElement("dialog");
  dialog.id = DIALOG_ID;
  dialog.className = "image-zoom-dialog";
  dialog.setAttribute("aria-labelledby", "image-zoom-caption");
  dialog.innerHTML = `<div class="image-zoom-header">
    <p id="image-zoom-caption" class="image-zoom-caption"></p>
    <button type="button" class="secondary image-zoom-close" data-close-image-zoom>閉じる</button>
  </div>
  <div class="image-zoom-stage">
    <img class="image-zoom-img" alt="" />
  </div>`;

  const closeButton = dialog.querySelector<HTMLButtonElement>("[data-close-image-zoom]");
  closeButton?.addEventListener("click", () => {
    if (dialog.open) dialog.close();
  });

  dialog.addEventListener("click", (event) => {
    if (event.target === dialog && dialog.open) {
      dialog.close();
    }
  });

  dialog.addEventListener("close", () => {
    const img = dialog.querySelector<HTMLImageElement>(".image-zoom-img");
    img?.removeAttribute("src");
    const trigger = activeTrigger;
    activeTrigger = null;
    if (trigger && trigger.isConnected) {
      trigger.focus();
    }
  });

  document.body.appendChild(dialog);
  return dialog;
}

export function openImageZoomModal(
  src: string,
  alt: string,
  trigger?: HTMLElement | null,
): void {
  if (!src) return;
  const dialog = ensureImageZoomDialog();
  const img = dialog.querySelector<HTMLImageElement>(".image-zoom-img");
  const caption = dialog.querySelector<HTMLElement>("#image-zoom-caption");
  if (!img || !caption) return;

  img.src = src;
  img.alt = alt;
  caption.textContent = alt || "解説画像";
  activeTrigger = trigger ?? null;

  if (!dialog.open) {
    dialog.showModal();
  }
}

export function closeImageZoomModal(): void {
  if (typeof document === "undefined") return;
  const dialog = document.getElementById(DIALOG_ID);
  if (dialog instanceof HTMLDialogElement && dialog.open) {
    dialog.close();
  }
}

export function bindExplanationImageZoom(root: ParentNode): void {
  root
    .querySelectorAll<HTMLImageElement>(ZOOMABLE_EXPLANATION_IMAGE_SELECTOR)
    .forEach((image) => {
      if (image.dataset.zoomBound === "1") return;
      image.dataset.zoomBound = "1";
      image.classList.add("is-zoomable-image");
      image.tabIndex = 0;
      image.setAttribute("role", "button");
      image.setAttribute(
        "aria-label",
        image.alt ? `${image.alt}（クリックで拡大表示）` : "解説画像を拡大表示",
      );
      image.title = "クリックで拡大表示";

      const frame = image.closest<HTMLElement>(".image-frame");
      if (frame) {
        frame.classList.add("is-zoomable");
        if (!frame.querySelector(".image-zoom-hint")) {
          const hint = document.createElement("span");
          hint.className = "image-zoom-hint";
          hint.setAttribute("aria-hidden", "true");
          hint.textContent = "クリックで拡大";
          frame.appendChild(hint);
        }
      }

      const openCurrent = () => {
        if (image.closest(".image-frame.is-error")) return;
        const src = image.currentSrc || image.getAttribute("src") || "";
        if (!src) return;
        openImageZoomModal(src, image.alt, image);
      };

      image.addEventListener("click", openCurrent);
      image.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          openCurrent();
        }
      });
    });
}
