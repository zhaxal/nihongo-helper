/**
 * An always-on-top window for the answer (Document Picture-in-Picture,
 * Chrome 116+). On one laptop screen the meeting can then take the whole
 * display, with what to say floating over it -- instead of splitting the
 * screen in half and reading at the edge of your vision.
 */
interface DocumentPictureInPicture {
  requestWindow(options?: { width?: number; height?: number }): Promise<Window>;
  window: Window | null;
}

declare global {
  interface Window {
    documentPictureInPicture?: DocumentPictureInPicture;
  }
}

export const pipSupported = typeof window !== 'undefined' && 'documentPictureInPicture' in window;

/** The new window starts blank: it needs this page's styles to look like it. */
function copyStyles(target: Document) {
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const style = target.createElement('style');
      style.textContent = Array.from(sheet.cssRules).map((r) => r.cssText).join('\n');
      target.head.appendChild(style);
    } catch {
      // Cross-origin sheet (a web font): link it instead of reading it.
      if (sheet.href) {
        const link = target.createElement('link');
        link.rel = 'stylesheet';
        link.href = sheet.href;
        target.head.appendChild(link);
      }
    }
  }
}

export async function openPip(): Promise<Window> {
  const pip = await window.documentPictureInPicture!.requestWindow({ width: 460, height: 440 });
  copyStyles(pip.document);
  pip.document.title = '日本語ヘルパー';
  pip.document.documentElement.lang = 'en';
  pip.document.documentElement.dataset.theme = document.documentElement.dataset.theme || 'dark';
  pip.document.body.classList.add('pip');
  return pip;
}
