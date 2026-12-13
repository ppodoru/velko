/**
 * Mermaid / 인라인 SVG 다이어그램의 라이트박스 변환, PNG 복사, SVG 저장 유틸리티
 */

function normalizeSvgForExport(svgEl: SVGSVGElement): { serialized: string; width: number; height: number } {
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  if (!clone.getAttribute('xmlns')) {
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  }
  if (!clone.getAttribute('xmlns:xlink')) {
    clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
  }

  const rect = svgEl.getBoundingClientRect();
  let width = Math.round(rect.width);
  let height = Math.round(rect.height);

  const vb = svgEl.viewBox?.baseVal;
  if ((!width || !height) && vb && vb.width > 0 && vb.height > 0) {
    width = Math.round(vb.width);
    height = Math.round(vb.height);
  }
  if (!width) width = 800;
  if (!height) height = 450;

  if (!clone.getAttribute('width')) clone.setAttribute('width', String(width));
  if (!clone.getAttribute('height')) clone.setAttribute('height', String(height));

  const serialized = new XMLSerializer().serializeToString(clone);
  return { serialized, width, height };
}

export function svgElementToDataUrl(svgEl: SVGSVGElement): string {
  const { serialized } = normalizeSvgForExport(svgEl);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(serialized)}`;
}

export function downloadSvgElement(svgEl: SVGSVGElement, filename = 'velko-diagram.svg'): void {
  const { serialized } = normalizeSvgForExport(svgEl);
  const blob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copySvgElementAsPng(svgEl: SVGSVGElement): Promise<boolean> {
  const { serialized, width, height } = normalizeSvgForExport(svgEl);
  const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(serialized)}`;

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('SVG 이미지 로드 실패'));
    el.src = dataUrl;
  });

  const scale = 2;
  const pad = 24;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round((width + pad * 2) * scale));
  canvas.height = Math.max(1, Math.round((height + pad * 2) * scale));

  const ctx = canvas.getContext('2d');
  if (!ctx) return false;

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.drawImage(img, pad, pad, width, height);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) return false;

  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  return true;
}
