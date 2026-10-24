// XMP sidecar：把整套编辑参数存成照片旁边的 .xmp，参数不进图、可跨图套用。
//
// 为什么不做 Adobe Camera Raw 字段映射：crs 命名空间只覆盖曝光/对比/高光那一小撮滑杆，
// 而 LumEdit 的参数面（曲线、可选颜色、通道混合、局部蒙版、修饰笔画……）远超出它。
// 做半套映射会造成「导出时静默丢一半」，比不互通更糟。这里存 LumEdit 自有命名空间，
// 保证**往返无损**；跨软件互通要另做一层显式转换，不在本文件内假装支持。
import { ensureParams, type EditParams } from '@/types/EditParams';

const NS = 'https://lumedit.app/ns/1.0/';
const MARKER = 'LumEdit:params';
const VERSION = '1';

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromBase64(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/** 生成 XMP 文本。参数以 base64(JSON) 放在自定义命名空间里，避免 XML 转义踩坑。 */
export function buildXmp(params: EditParams, title = ''): string {
  const payload = toBase64(JSON.stringify(params));
  const safeTitle = title.replace(/[<>&"']/g, '');
  return [
    '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>',
    '<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="LumEdit">',
    ' <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    `  <rdf:Description xmlns:LumEdit="${NS}"`,
    `    LumEdit:version="${VERSION}"`,
    safeTitle ? `    dc:title="${safeTitle}" xmlns:dc="http://purl.org/dc/elements/1.1/"` : '',
    `    ${MARKER}="${payload}">`,
    '  </rdf:Description>',
    ' </rdf:RDF>',
    '</x:xmpmeta>',
    '<?xpacket end="w"?>',
  ]
    .filter((line) => line !== '')
    .join('\n');
}

/** 解析 XMP：取出 LumEdit 参数段并做完整归一化（脏输入不会污染渲染端）。返回 null 表示不是我们的 sidecar。 */
export function parseXmp(text: string): EditParams | null {
  const m = text.match(/LumEdit:params\s*=\s*"([A-Za-z0-9+/=]+)"/);
  if (!m) return null;
  try {
    const json = fromBase64(m[1]);
    const raw = JSON.parse(json);
    if (!raw || typeof raw !== 'object') return null;
    return ensureParams(raw as Partial<EditParams>);
  } catch {
    return null;
  }
}

/** sidecar 路径：与照片同目录、同名，扩展名换成 .xmp */
export function sidecarPathOf(imagePath: string): string {
  const i = imagePath.lastIndexOf('.');
  return (i > 0 ? imagePath.slice(0, i) : imagePath) + '.xmp';
}
