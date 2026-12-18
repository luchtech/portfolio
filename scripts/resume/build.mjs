#!/usr/bin/env node
// Builds the resume files in public/ from resume.json (JSON Resume schema).
//
//   npm run resume
//
// Writes two versions, each as DOCX and PDF:
//   public/resume.docx, public/resume.pdf          the designed resume
//   public/resume-ats.docx, public/resume-ats.pdf  a plain one for job-site
//                                                  upload and autofill
//
// No npm dependencies: the DOCX files are written by hand (a DOCX is a zip of
// a few XML files). The PDFs are converted with LibreOffice (`soffice`); if it
// isn't installed, the DOCX files are still written and the PDFs are skipped.

import { readFileSync, writeFileSync, mkdtempSync, rmSync, copyFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { deflateRawSync, crc32 } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const resume = JSON.parse(readFileSync(join(root, 'resume.json'), 'utf8'));
const out = join(root, 'public');

// ---------- helpers ----------

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDate = (d) => {
  if (!d) return 'Present';
  const [y, m] = d.split('-');
  return m ? `${MONTHS[Number(m) - 1]} ${y}` : y;
};
const bare = (url) => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');

// Consecutive work entries at the same employer, in resume order.
function groupByEmployer(work) {
  const groups = [];
  for (const w of work) {
    const last = groups.at(-1);
    if (last && last[0].name === w.name) last.push(w);
    else groups.push([w]);
  }
  return groups;
}

// ---------- minimal zip (DOCX container) ----------

function zip(files) {
  const chunks = [];
  const central = [];
  let offset = 0;
  // Fixed DOS timestamp (1 Jan 2026) so rebuilding unchanged input gives the same bytes.
  const time = 0, date = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const [name, content] of files) {
    const data = Buffer.from(content, 'utf8');
    const comp = deflateRawSync(data);
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, comp);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(8, 10);
    cen.writeUInt16LE(time, 12);
    cen.writeUInt16LE(date, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(comp.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += local.length + nameBuf.length + comp.length;
  }
  const cenSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cenSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...central, end]);
}

// ---------- WordprocessingML builder ----------

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const ACCENT = '1F4E79';

class Doc {
  constructor() {
    this.body = [];
    this.links = [];
  }
  link(url) {
    const id = `rLink${this.links.length + 1}`;
    this.links.push({ id, url });
    return id;
  }
  // A text run. opts: b, i, size (pt), color
  run(text, o = {}) {
    const rpr = [
      o.b ? '<w:b/><w:bCs/>' : '',
      o.i ? '<w:i/><w:iCs/>' : '',
      o.color ? `<w:color w:val="${o.color}"/>` : '',
      o.size ? `<w:sz w:val="${o.size * 2}"/><w:szCs w:val="${o.size * 2}"/>` : '',
    ].join('');
    const parts = String(text).split('\t');
    return parts
      .map((t, i) => `${i ? '<w:r><w:tab/></w:r>' : ''}<w:r><w:rPr>${rpr}</w:rPr><w:t xml:space="preserve">${esc(t)}</w:t></w:r>`)
      .join('');
  }
  hyper(text, url, o = {}) {
    return `<w:hyperlink r:id="${this.link(url)}" w:history="1">${this.run(text, o)}</w:hyperlink>`;
  }
  // A paragraph. opts: after/before (pt*20), line, keepNext, border, tabRight, bullet, style
  p(runs, o = {}) {
    const ppr = [
      o.style ? `<w:pStyle w:val="${o.style}"/>` : '',
      o.keepNext ? '<w:keepNext/>' : '',
      o.bullet ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' : '',
      o.border ? `<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="${ACCENT}"/></w:pBdr>` : '',
      o.tabRight ? `<w:tabs><w:tab w:val="right" w:pos="${o.tabRight}"/></w:tabs>` : '',
      `<w:spacing w:before="${o.before ?? 0}" w:after="${o.after ?? 0}"${o.line ? ` w:line="${o.line}" w:lineRule="auto"` : ''}/>`,
    ].join('');
    this.body.push(`<w:p><w:pPr>${ppr}</w:pPr>${Array.isArray(runs) ? runs.join('') : runs}</w:p>`);
  }
  files(title) {
    const sect =
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="720" w:right="864" w:bottom="720" w:left="864" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>';
    const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}"><w:body>${this.body.join('')}${sect}</w:body></w:document>`;
    const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
<Relationship Id="rNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
${this.links.map((l) => `<Relationship Id="${l.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${esc(l.url)}" TargetMode="External"/>`).join('\n')}
</Relationships>`;
    const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${W_NS}">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="20"/><w:szCs w:val="20"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="252" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:bCs/><w:color w:val="${ACCENT}"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:left="360" w:hanging="216"/></w:pPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="${ACCENT}"/></w:rPr></w:style>
</w:styles>`;
    const numbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="${W_NS}"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="360" w:hanging="216"/></w:pPr><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/></w:rPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
    const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`;
    const pkgRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`;
    const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${esc(title)}</dc:title><dc:creator>${esc(resume.basics.name)}</dc:creator><dc:language>en-US</dc:language></cp:coreProperties>`;
    const app = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>resume.json build script</Application></Properties>`;
    return [
      ['[Content_Types].xml', types],
      ['_rels/.rels', pkgRels],
      ['docProps/core.xml', core],
      ['docProps/app.xml', app],
      ['word/document.xml', document],
      ['word/_rels/document.xml.rels', rels],
      ['word/styles.xml', styles],
      ['word/numbering.xml', numbering],
    ];
  }
}

const { basics } = resume;
const place = [basics.location?.city, 'Philippines'].filter(Boolean).join(', ');
const profileUrl = (network) => basics.profiles.find((p) => p.network === network)?.url;

// ---------- designed resume ----------

function designed() {
  const d = new Doc();
  const body = { size: 10 };
  const RIGHT = 10178; // text width in twips, for the right-aligned dates

  d.p(d.run(basics.name, { b: true, size: 18 }), { after: 20 });
  d.p(d.run(basics.label, { b: true, size: 11, color: ACCENT }), { after: 40 });
  d.p(
    [
      d.run(`${place} · ${basics['x-availability']} · ${basics.phone} · `, body),
      d.hyper(basics.email, `mailto:${basics.email}`, { ...body, color: ACCENT }),
    ],
    { line: 252 }
  );
  const links = [basics.url, ...basics.profiles.map((p) => p.url)];
  d.p(
    links.flatMap((u, i) => [i ? d.run(' · ', body) : '', d.hyper(bare(u), u, { ...body, color: ACCENT })]),
    { line: 252 }
  );

  const heading = (t) =>
    d.p(d.run(t, { b: true, size: 11, color: ACCENT }), { keepNext: true, border: true, before: 140, after: 60 });

  heading('SUMMARY');
  d.p(d.run(basics.summary, body), { line: 252 });

  heading('SKILLS');
  for (const s of resume.skills) {
    d.p([d.run(`${s.name}: `, { ...body, b: true }), d.run(s.keywords.join(', '), body)], { line: 252, after: 20 });
  }

  heading('EXPERIENCE');
  for (const group of groupByEmployer(resume.work)) {
    const first = group[0];
    d.p([d.run(first.name, { b: true, size: 10.5 }), d.run(` — ${first.location}`, body)], {
      keepNext: true,
      before: 100,
      after: 20,
    });
    // An entry with bullets pulls in the titles of the later, bullet-less
    // entries before them (several titles held under one set of bullets).
    for (let i = 0; i < group.length; i++) {
      const w = group[i];
      const titles = [w];
      if (w.highlights?.length) {
        while (group[i + 1] && !group[i + 1].highlights?.length) titles.push(group[++i]);
      }
      for (const t of titles) {
        d.p([d.run(t.position, { ...body, i: true }), d.run(`\t${fmtDate(t.startDate)} – ${fmtDate(t.endDate)}`, body)], {
          keepNext: true,
          tabRight: RIGHT,
          after: 20,
        });
      }
      for (const h of w.highlights ?? []) d.p(d.run(h, body), { style: 'ListParagraph', bullet: true, after: 10, line: 248 });
    }
  }

  heading('PROJECTS');
  for (const p of resume.projects) {
    const urls = [p.url, ...(p['x-links'] ?? [])].filter(Boolean);
    d.p(
      [
        d.run(p.name, { ...body, b: true }),
        d.run(` — ${p.description}`, body),
        ...urls.flatMap((u, i) => [d.run(i ? ' · ' : ' — ', body), d.hyper(bare(u), u, { ...body, color: ACCENT })]),
      ],
      { line: 252, after: 20 }
    );
  }

  heading('EDUCATION');
  for (const e of resume.education) {
    d.p(
      [
        d.run(e.institution, { ...body, b: true }),
        d.run(` — ${e.location.split(',')[0]} · ${e.studyType}\t${e.startDate} – ${e.endDate}`, body),
      ],
      { tabRight: RIGHT }
    );
  }
  return d;
}

// ---------- plain resume for job sites ----------
// One column, standard section names, no tabs or tables. Each role is its own
// block with title, company, location and dates on separate lines, and the
// company is repeated for every title held there, so autofill parsers can
// match each field.

function plain() {
  const d = new Doc();
  const body = { size: 10 };
  const heading = (t) => d.p(d.run(t, { b: true, size: 12, color: ACCENT }), { style: 'Heading1', before: 200, after: 60 });

  d.p(d.run(basics.name, { b: true, size: 18 }), { after: 20 });
  d.p(d.run(basics.label.replace(' — ', ', '), { b: true, size: 11 }), { after: 60 });
  d.p(d.run(`${place} (${basics['x-availability'].toLowerCase()})`, body));
  d.p(d.run(`Phone: ${basics.phone}`, body));
  d.p([d.run('Email: ', body), d.hyper(basics.email, `mailto:${basics.email}`, { ...body, color: ACCENT })]);
  d.p([d.run('Website: ', body), d.hyper(basics.url, basics.url, { ...body, color: ACCENT })]);
  for (const p of basics.profiles) d.p([d.run(`${p.network}: `, body), d.hyper(p.url, p.url, { ...body, color: ACCENT })]);

  heading('Summary');
  d.p(d.run(basics.summary, body), { line: 264 });

  heading('Work Experience');
  resume.work.forEach((w, i) => {
    d.p(d.run(w.position, { ...body, b: true }), { keepNext: true, before: i ? 160 : 0 });
    d.p(d.run(w.name, body), { keepNext: true });
    d.p(d.run(w.location, body), { keepNext: true });
    d.p(d.run(`${fmtDate(w.startDate)} - ${fmtDate(w.endDate)}`, body), { keepNext: !!w.highlights?.length, after: 40 });
    for (const h of w.highlights ?? []) d.p(d.run(h, body), { style: 'ListParagraph', bullet: true, after: 20, line: 264 });
  });

  heading('Education');
  for (const e of resume.education) {
    d.p(d.run(e.institution, { ...body, b: true }));
    d.p(d.run(e.studyType, body));
    d.p(d.run(e.location, body));
    d.p(d.run(`${e.startDate} - ${e.endDate}`, body));
  }

  heading('Skills');
  for (const s of resume.skills) {
    d.p([d.run(`${s.name}: `, { ...body, b: true }), d.run(s.keywords.join(', '), body)], { after: 40, line: 264 });
  }

  heading('Projects');
  for (const p of resume.projects) {
    const urls = [p.url, ...(p['x-links'] ?? [])].filter(Boolean);
    d.p(d.run(p.name, { ...body, b: true }), { keepNext: true, before: 60 });
    d.p(d.run(p.description, body));
    for (const u of urls) d.p(d.hyper(u, u, { ...body, color: ACCENT }));
  }
  return d;
}

// ---------- write ----------

const outputs = [
  ['resume', designed(), `${basics.name} — Resume`],
  ['resume-ats', plain(), `${basics.name} — Resume`],
];
for (const [name, doc, title] of outputs) {
  writeFileSync(join(out, `${name}.docx`), zip(doc.files(title)));
  console.log(`wrote public/${name}.docx`);
}

const soffice = ['soffice', 'libreoffice', '/Applications/LibreOffice.app/Contents/MacOS/soffice'].find((bin) => {
  try {
    execFileSync(bin, ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
});
if (!soffice) {
  console.warn('LibreOffice (soffice) not found, so the PDFs were not rebuilt.');
} else {
  const tmp = mkdtempSync(join(tmpdir(), 'resume-'));
  try {
    for (const [name] of outputs) {
      execFileSync(soffice, ['--headless', '--convert-to', 'pdf', '--outdir', tmp, join(out, `${name}.docx`)], {
        stdio: 'ignore',
      });
      const pdf = join(tmp, `${name}.pdf`);
      if (!existsSync(pdf)) throw new Error(`LibreOffice did not produce ${name}.pdf`);
      copyFileSync(pdf, join(out, `${name}.pdf`));
      console.log(`wrote public/${name}.pdf`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
