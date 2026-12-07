"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { strToU8, zipSync } from "fflate";
import LanPrint from "./lan-print";

type Vec3 = [number, number, number];
type Triangle = [number, number, number];
type Mesh = { vertices: Vec3[]; triangles: Triangle[] };
type SignStyle = "tagline" | "split";
type TextMask = { canvas: HTMLCanvasElement; x: number; y: number; width: number; height: number; ppm: number };

const SIGN_WIDTH = 275;
const SIGN_HEIGHT = 80;
const BASE_HEIGHT = 2.4;
const TEXT_HEIGHT = 0.4;
const BLUE = "#042f56";
const WHITE = "#f7f5ef";
const SAMPLE_NAMES = ["Bill Duce", "Justin Hayes", "Nicholas Vassos"];
const SPLIT_BASE = 0.81;
const SPLIT_TOP = 1.48;
const PANEL_X = 134.5;
const PANEL_Y = 37;
const BORDER = 2;
const FONT_STACK = 'Futura, "Trebuchet MS", Arial, sans-serif';
const PARTS_PER_SIGN = 5;

function xmlEscape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function safeFileName(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
}

function addBox(mesh: Mesh, x1: number, y1: number, x2: number, y2: number, z1: number, z2: number) {
  const offset = mesh.vertices.length;
  mesh.vertices.push(
    [x1, y1, z1], [x2, y1, z1], [x2, y2, z1], [x1, y2, z1],
    [x1, y1, z2], [x2, y1, z2], [x2, y2, z2], [x1, y2, z2],
  );
  const faces: Triangle[] = [
    [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7],
    [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5],
    [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
  ];
  mesh.triangles.push(...faces.map(([a, b, c]) => [a + offset, b + offset, c + offset] as Triangle));
}

function rasterizeText(text: string, options: {
  fontSizeMm: number;
  maxWidthMm: number;
  weight: 500 | 700;
  pixelsPerMm?: number;
}) {
  const ppm = options.pixelsPerMm ?? 4;
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(options.maxWidthMm * ppm + 80);
  canvas.height = Math.ceil(options.fontSizeMm * ppm * 2.2 + 60);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas support is required to generate text.");

  let fontSize = options.fontSizeMm * ppm;
  ctx.font = `${options.weight} ${fontSize}px ${FONT_STACK}`;
  const measurement = ctx.measureText(text);
  const measured = Math.max(measurement.width, measurement.actualBoundingBoxLeft + measurement.actualBoundingBoxRight);
  const maxWidth = options.maxWidthMm * ppm;
  if (measured > maxWidth) fontSize *= maxWidth / measured;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = `${options.weight} ${fontSize}px ${FONT_STACK}`;
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#fff";
  const metrics = ctx.measureText(text);
  const ascent = Math.ceil(metrics.actualBoundingBoxAscent || fontSize * 0.8);
  const descent = Math.ceil(metrics.actualBoundingBoxDescent || fontSize * 0.2);
  const left = 24;
  const baseline = 24 + ascent;
  ctx.fillText(text, left, baseline);

  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let minX = canvas.width;
  let maxX = 0;
  let minY = canvas.height;
  let maxY = 0;
  for (let y = Math.max(0, baseline - ascent - 2); y <= Math.min(canvas.height - 1, baseline + descent + 2); y += 1) {
    for (let x = 0; x < canvas.width; x += 1) {
      if (data[(y * canvas.width + x) * 4 + 3] > 112) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
  }

  return {
    canvas, data, x: minX, y: minY, ppm,
    width: Math.max(0, maxX - minX + 1),
    height: Math.max(0, maxY - minY + 1),
  };
}

function extrudeMask(mask: TextMask & { data: Uint8ClampedArray }, left: number, centerY: number, z1: number, z2: number, mirror = false) {
  const mesh: Mesh = { vertices: [], triangles: [] };
  const { canvas, data, ppm } = mask;
  const overlap = 0.025;
  const endX = mask.x + mask.width;
  for (let y = mask.y; y < mask.y + mask.height; y += 1) {
    let x = mask.x;
    while (x < endX) {
      while (x < endX && data[(y * canvas.width + x) * 4 + 3] <= 112) x += 1;
      if (x === endX) break;
      const runStart = x;
      while (x < endX && data[(y * canvas.width + x) * 4 + 3] > 112) x += 1;
      const x1 = left + (mirror ? endX - x : runStart - mask.x) / ppm - overlap;
      const x2 = left + (mirror ? endX - runStart : x - mask.x) / ppm + overlap;
      const y2 = centerY + mask.height / ppm / 2 - (y - mask.y) / ppm + overlap;
      const y1 = y2 - 1 / ppm - overlap * 2;
      addBox(mesh, x1, y1, x2, y2, z1, z2);
    }
  }
  return mesh;
}

function textToMesh(text: string, options: Parameters<typeof rasterizeText>[1] & { centerY: number }) {
  const mask = rasterizeText(text, options);
  return extrudeMask(mask, -mask.width / mask.ppm / 2, options.centerY, BASE_HEIGHT, BASE_HEIGHT + TEXT_HEIGHT);
}

function splitLayout(name: string) {
  const [first, ...rest] = name.toLocaleUpperCase().split(/\s+/);
  const last = rest.join(" ");
  const measure = (text: string, fontSizeMm: number, maxWidthMm: number) =>
    rasterizeText(text, { fontSizeMm, maxWidthMm, weight: 700, pixelsPerMm: 5 });
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) throw new Error("Canvas support is required to generate text.");
  const inkWidth = (text: string, fontSizeMm: number) => {
    ctx.font = `700 ${fontSizeMm * 5}px ${FONT_STACK}`;
    const metrics = ctx.measureText(text);
    return (metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight) / 5;
  };
  const textWidth = (mask: TextMask) => mask.width / mask.ppm;
  const wide = inkWidth(first, 22) > 106;
  const split = wide ? 12.5 : -12.5;
  const leftGap = wide ? 6 : 8.5;
  const rightGap = wide ? 6 : 10.5;
  const fontSize = wide ? 24 : 22;
  const firstWidth = split + PANEL_X - BORDER - leftGap * 2;
  const panelWidth = PANEL_X - split;
  const lastWidth = panelWidth - rightGap * 2;
  // Fit both names together so their lettering keeps the same scale.
  const fittedSize = fontSize * Math.min(1, firstWidth / inkWidth(first, fontSize), lastWidth / inkWidth(last, fontSize));
  const firstMask = measure(first, fittedSize, firstWidth + 5);
  const lastMask = measure(last, fittedSize, lastWidth + 5);
  const lastInkWidth = textWidth(lastMask);
  return {
    split,
    first: { mask: firstMask, left: split - leftGap - textWidth(firstMask) },
    last: {
      mask: lastMask,
      left: lastInkWidth >= panelWidth * 0.8 ? split + (panelWidth - lastInkWidth) / 2 : split + rightGap,
    },
  };
}

function splitPanel(split: number): Mesh {
  const mesh: Mesh = { vertices: [], triangles: [] };
  const outer = [[-PANEL_X, -PANEL_Y], [PANEL_X, -PANEL_Y], [PANEL_X, PANEL_Y], [-PANEL_X, PANEL_Y]];
  const inner = [
    [-PANEL_X + BORDER, -PANEL_Y + BORDER], [split, -PANEL_Y + BORDER],
    [split, PANEL_Y - BORDER], [-PANEL_X + BORDER, PANEL_Y - BORDER],
  ];
  for (const z of [SPLIT_BASE - 0.005, SPLIT_TOP]) {
    for (const [x, y] of [...outer, ...inner]) mesh.vertices.push([x, y, z]);
  }
  for (let a = 0; a < 4; a += 1) {
    const b = (a + 1) % 4;
    mesh.triangles.push(
      [a, b + 4, b], [a, a + 4, b + 4], // Bottom
      [a + 8, b + 8, b + 12], [a + 8, b + 12, a + 12], // Top
      [a, b, b + 8], [a, b + 8, a + 8], // Outside wall
      [a + 4, b + 12, b + 4], [a + 4, a + 12, b + 12], // Inside wall
    );
  }
  return mesh;
}

function signParts(name: string, style: SignStyle) {
  const base: Mesh = { vertices: [], triangles: [] };
  addBox(base, -SIGN_WIDTH / 2, -SIGN_HEIGHT / 2, SIGN_WIDTH / 2, SIGN_HEIGHT / 2, 0,
    style === "split" ? SPLIT_BASE : BASE_HEIGHT);
  const parts = [{ mesh: base, label: "Sign base", extruder: 2, negative: false }];
  if (style === "tagline") {
    return [...parts, { mesh: createBlueMesh(name), label: "Lettering and branding", extruder: 1, negative: false }];
  }
  const { split, first, last } = splitLayout(name);
  const maker = rasterizeText("Made by Cornerstone", { fontSizeMm: 6.5, maxWidthMm: 75, weight: 700 });
  parts.push(
    { mesh: splitPanel(split), label: "Blue panel and border", extruder: 1, negative: false },
    { mesh: extrudeMask(first.mask, first.left, 0, SPLIT_BASE - 0.005, SPLIT_TOP), label: "First name", extruder: 1, negative: false },
    { mesh: extrudeMask(last.mask, last.left, 0, SPLIT_BASE, SPLIT_TOP + 0.01), label: "Last name cutout", extruder: 1, negative: true },
    { mesh: extrudeMask(maker, 91 - maker.width / maker.ppm / 2, -30, -0.005, 0.4, true), label: "Made by Cornerstone", extruder: 2, negative: true },
  );
  return parts.filter(({ mesh }) => mesh.triangles.length > 0);
}
function createBlueMesh(name: string) {
  const mesh = textToMesh(name, {
    centerY: 14,
    fontSizeMm: 20,
    maxWidthMm: 232,
    weight: 700,
    pixelsPerMm: 5,
  });
  const tagline = textToMesh("Cornerstone Association of REALTORS®", {
    centerY: -18,
    fontSizeMm: 7.5,
    maxWidthMm: 225,
    weight: 500,
    pixelsPerMm: 4,
  });
  const vertexOffset = mesh.vertices.length;
  mesh.vertices.push(...tagline.vertices);
  mesh.triangles.push(...tagline.triangles.map(([a, b, c]): Triangle =>
    [a + vertexOffset, b + vertexOffset, c + vertexOffset]));
  addBox(mesh, -117.5, -3.3, 117.5, -2.55, BASE_HEIGHT, BASE_HEIGHT + TEXT_HEIGHT);
  return mesh;
}

function meshXml(mesh: Mesh) {
  const vertices = mesh.vertices
    .map(([x, y, z]) => `<vertex x="${x.toFixed(5)}" y="${y.toFixed(5)}" z="${z.toFixed(5)}"/>`)
    .join("");
  const triangles = mesh.triangles
    .map(([v1, v2, v3]) => `<triangle v1="${v1}" v2="${v2}" v3="${v3}"/>`)
    .join("");
  return `<mesh><vertices>${vertices}</vertices><triangles>${triangles}</triangles></mesh>`;
}

function createModel(signs: ReturnType<typeof signParts>[]) {
  const resources: string[] = [
    `<basematerials id="1"><base name="Warm White" displaycolor="${WHITE}FF"/><base name="Realtor Blue" displaycolor="${BLUE}FF"/></basematerials>`,
  ];
  const items: string[] = [];
  const meshes: string[] = [];
  const uuid = () => crypto.randomUUID();

  signs.forEach((parts, index) => {
    const signId = signObjectId(index);
    const plate = Math.floor(index / 3);
    const slot = index % 3;
    const col = plate % 2;
    const row = Math.floor(plate / 2);
    const x = 163.5 + col * 424;
    const y = 228 - slot * 82 - row * 414;
    const components = parts.map(({ mesh }, part) => {
      const id = signId - PARTS_PER_SIGN + part;
      meshes.push(`<object id="${id}" p:UUID="${uuid()}" type="model">${meshXml(mesh)}</object>`);
      return `<component p:path="/3D/Objects/signs.model" objectid="${id}" p:UUID="${uuid()}"/>`;
    });
    resources.push(`<object id="${signId}" p:UUID="${uuid()}" type="model"><components>${components.join("")}</components></object>`);
    items.push(`<item objectid="${signId}" p:UUID="${uuid()}" transform="1 0 0 0 1 0 0 0 1 ${x.toFixed(3)} ${y.toFixed(3)} 0" printable="1"/>`);
  });

  const header = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" requiredextensions="p">
<metadata name="Application">BambuStudio-02.01.01.52</metadata>
<metadata name="BambuStudio:3mfVersion">1</metadata>`;
  return {
    model: `${header}
<metadata name="Title">Cornerstone car signs</metadata>
<metadata name="Designer">Cornerstone Association of REALTORS®</metadata>
<resources>${resources.join("")}</resources>
<build p:UUID="${uuid()}">${items.join("")}</build>
</model>`,
    meshes: `${header}<resources>${meshes.join("")}</resources><build/></model>`,
  };
}

function signObjectId(index: number) {
  return 10 + index * (PARTS_PER_SIGN + 1) + PARTS_PER_SIGN;
}

function createModelSettings(names: string[], signs: ReturnType<typeof signParts>[]) {
  const objects = names.map((name, index) => {
    const signId = signObjectId(index);
    const parts = signs[index].map(({ mesh, label, extruder, negative }, part) =>
      `<part id="${signId - PARTS_PER_SIGN + part}" subtype="${negative ? "negative_part" : "normal_part"}">
<metadata key="name" value="${xmlEscape(label)}"/><metadata key="extruder" value="${extruder}"/>
<mesh_stat face_count="${mesh.triangles.length}" edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0"/>
</part>`).join("");
    return `<object id="${signId}">
<metadata key="name" value="${xmlEscape(name)}"/><metadata key="extruder" value="1"/>
${parts}
</object>`;
  }).join("");

  const plateCount = Math.ceil(names.length / 3);
  const plates = Array.from({ length: plateCount }, (_, plate) => {
    const instances = names.slice(plate * 3, plate * 3 + 3).map((_, slot) => {
      const index = plate * 3 + slot;
      const signId = signObjectId(index);
      return `<model_instance><metadata key="object_id" value="${signId}"/><metadata key="instance_id" value="0"/><metadata key="identify_id" value="${1000 + index}"/></model_instance>`;
    }).join("");
    return `<plate><metadata key="plater_id" value="${plate + 1}"/><metadata key="plater_name" value="Plate ${plate + 1}"/><metadata key="locked" value="false"/>${instances}</plate>`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8"?><config>${objects}${plates}</config>`;
}

async function create3mf(names: string[], style: SignStyle) {
  const projectSettings = await fetch("/template/project_settings.config").then((response) => {
    if (!response.ok) throw new Error("Could not load the H2D project profile.");
    return response.text();
  });
  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/><Default Extension="config" ContentType="application/octet-stream"/></Types>`;
  const relationships = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;
  const meshRelationship = relationships.replace("/3D/3dmodel.model", "/3D/Objects/signs.model");
  const signs = names.map((name) => signParts(name, style));
  const { model, meshes } = createModel(signs);
  return zipSync({
    "[Content_Types].xml": strToU8(contentTypes),
    "_rels/.rels": strToU8(relationships),
    "3D/3dmodel.model": strToU8(model),
    "3D/_rels/3dmodel.model.rels": strToU8(meshRelationship),
    "3D/Objects/signs.model": strToU8(meshes),
    "Metadata/model_settings.config": strToU8(createModelSettings(names, signs)),
    "Metadata/project_settings.config": strToU8(projectSettings),
  }, { level: 6 });
}

function SplitPreview({ name }: { name: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let cancelled = false;
    void document.fonts.ready.then(() => {
      const ctx = canvas.current?.getContext("2d");
      if (!ctx || cancelled) return;
      const ppm = 5;
      const { split, first, last } = splitLayout(name);
      ctx.setTransform(ppm, 0, 0, ppm, SIGN_WIDTH * ppm / 2, SIGN_HEIGHT * ppm / 2);
      ctx.fillStyle = WHITE;
      ctx.fillRect(-SIGN_WIDTH / 2, -SIGN_HEIGHT / 2, SIGN_WIDTH, SIGN_HEIGHT);
      ctx.fillStyle = BLUE;
      ctx.fillRect(-PANEL_X, -PANEL_Y, PANEL_X * 2, PANEL_Y * 2);
      ctx.fillStyle = WHITE;
      ctx.fillRect(-PANEL_X + BORDER, -PANEL_Y + BORDER, split + PANEL_X - BORDER, 2 * (PANEL_Y - BORDER));
      for (const [index, { mask, left }] of [first, last].entries()) {
        if (!mask.width || !mask.height) continue;
        const ink = mask.canvas.getContext("2d");
        if (!ink) continue;
        ink.globalCompositeOperation = "source-in";
        ink.fillStyle = index === 0 ? BLUE : WHITE;
        ink.fillRect(mask.x, mask.y, mask.width, mask.height);
        ctx.drawImage(mask.canvas, mask.x, mask.y, mask.width, mask.height,
          left, -mask.height / mask.ppm / 2, mask.width / mask.ppm, mask.height / mask.ppm);
      }
    });
    return () => { cancelled = true; };
  }, [name]);

  return <canvas ref={canvas} className="split-preview" width={SIGN_WIDTH * 5} height={SIGN_HEIGHT * 5} />;
}

function SignPreview({ name, style }: { name: string; style: SignStyle }) {
  return (
    <div className="sign-preview" aria-label={`Preview for ${name}`}>
      {style === "split" ? <SplitPreview name={name} /> : (
        <>
          <div className="sign-name">{name || "Your Name"}</div>
          <div className="sign-rule" />
          <div className="sign-tagline">Cornerstone Association of REALTORS®</div>
        </>
      )}
    </div>
  );
}

export default function Home() {
  const [input, setInput] = useState(SAMPLE_NAMES.join("\n"));
  const [style, setStyle] = useState<SignStyle>("tagline");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("Ready to generate");
  const textarea = useRef<HTMLTextAreaElement>(null);
  const names = useMemo(() => input.split(/\r?\n/).map((name) => name.trim()).filter(Boolean).slice(0, 60), [input]);
  const plateCount = Math.ceil(names.length / 3);

  async function download3mf() {
    if (!names.length || busy) return;
    setBusy(true);
    setMessage("Building letter geometry…");
    try {
      await document.fonts.ready;
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const bytes = await create3mf(names, style);
      const blob = new Blob([bytes as BlobPart], { type: "model/3mf" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      const label = names.length === 1 ? safeFileName(names[0]) : `${names.length}-cornerstone-signs`;
      anchor.href = url;
      anchor.download = `${label}${style === "split" ? "-split" : ""}.3mf`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage(`Built ${names.length} sign${names.length === 1 ? "" : "s"} across ${plateCount} plate${plateCount === 1 ? "" : "s"}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Something went wrong while generating the file.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <header className="topbar">
        <div className="brand-mark">CS</div>
        <div>
          <p className="eyebrow">Cornerstone workshop</p>
          <h1>CAR Signage</h1>
        </div>
        <div className="status-pill"><span /> Signs generated locally</div>
      </header>

      <section className="workspace">
        <div className="editor-panel">
          <div className="panel-heading">
            <div><span className="step">01</span><h2>Add names</h2></div>
            <span className="counter">{names.length}/60</span>
          </div>
          <p className="helper">One sign per line. Blank lines are ignored.</p>
          <label htmlFor="sign-style">Sign style</label>
          <select id="sign-style" value={style} onChange={(event) => setStyle(event.target.value === "split" ? "split" : "tagline")}>
            <option value="tagline">Cornerstone tagline</option>
            <option value="split">Split colour</option>
          </select>
          {style === "split" && <p className="style-hint">The first word goes on the left. The rest goes on the right.</p>}
          <label htmlFor="names">Names</label>
          <textarea
            ref={textarea}
            id="names"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder={SAMPLE_NAMES.join("\n")}
            spellCheck={false}
          />
          <div className="input-actions">
            <button className="text-button" onClick={() => { setInput(""); textarea.current?.focus(); }}>Clear all</button>
            <span>{plateCount || 0} H2D plate{plateCount === 1 ? "" : "s"} · 3 per plate</span>
          </div>

          <div className="export-card">
            <div className="panel-heading compact"><div><span className="step">02</span><h2>Build the project</h2></div></div>
            <dl>
              <div><dt>Sign</dt><dd>275 × 80 × {style === "split" ? "1.48" : "2.8"} mm</dd></div>
              <div><dt>Material</dt><dd>2 colour · blue + white</dd></div>
              <div><dt>Output</dt><dd>Bambu Studio 3MF</dd></div>
            </dl>
            <button className="generate-button" onClick={download3mf} disabled={!names.length || busy}>
              <span>{busy ? "Building…" : "Generate 3MF"}</span><span aria-hidden="true">↗</span>
            </button>
            <p className="generation-status" role="status">{message}</p>
          </div>
        </div>

        <div className="preview-panel">
          <div className="preview-heading">
            <div><p className="eyebrow">Live layout</p><h2>Plate 01</h2></div>
            <span>H2D · 0.4 nozzle</span>
          </div>
          <div className="build-plate">
            <div className="plate-grid" />
            <div className="sign-stack">
              {(names.length ? names : ["Your Name"]).slice(0, 3).map((name, index) => <SignPreview name={name} style={style} key={`${name}-${index}`} />)}
            </div>
            <span className="axis axis-x">X</span><span className="axis axis-y">Y</span>
          </div>
          <div className="plate-summary">
            <span><i className="swatch blue" /> {style === "split" ? "Panel, border and first name" : "Raised lettering"}</span>
            <span><i className="swatch white" /> Sign base</span>
            {plateCount > 1 && <span className="more-plates">+ {plateCount - 1} more plate{plateCount > 2 ? "s" : ""}</span>}
          </div>
        </div>
      </section>

      <LanPrint />
      <footer><span>Geometry generated in your browser</span><span>Open generated sign projects in your slicer before printing.</span></footer>
    </main>
  );
}
