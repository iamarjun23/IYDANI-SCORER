// PDF export: the main process prints the live page (the same layout as the
// Print command, @page A4 with no margin) straight to a file.
import { state } from './state.js';

export async function exportPDF() {
  if (!window.hamsleka?.exportPdf) { alert('PDF export needs the desktop app.'); return; }
  await window.hamsleka.exportPdf((state.title || 'untitled').replace(/\s+/g, '_'));
}
