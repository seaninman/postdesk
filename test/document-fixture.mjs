// A small, two-page PDF composed entirely of ASCII. xref offsets are byte
// offsets. Use this in upload tests instead of accepting header-only data.
const page = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << >> >>'
const objects = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
  page,
  page,
]
let source = '%PDF-1.7\n'
let xref = 'xref\n0 5\n0000000000 65535 f \n'
for (const [index, object] of objects.entries()) {
  xref += String(source.length).padStart(10, '0') + ' 00000 n \n'
  source += index + 1 + ' 0 obj\n' + object + '\nendobj\n'
}
export const pdf = Buffer.from(
  source + xref + 'trailer\n<< /Root 1 0 R /Size 5 >>\nstartxref\n' + source.length + '\n%%EOF\n',
)
