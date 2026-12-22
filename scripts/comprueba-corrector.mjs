#!/usr/bin/env node
// El corrector (LanguageTool) que se acaba de montar ¿contesta en TODOS los idiomas que la app pide?
//
// Por qué existe: hasta la 0.5.0 la receta montaba el corrector con seis idiomas escritos a mano
// (es en pt fr ca nl) mientras la app pedía ocho desde julio de 2026 (también alemán e italiano).
// Nada lo avisaba: la app calla el fallo del corrector y se queda con su revisión tipográfica.
// Esta comprobación lee del FUENTE qué idiomas pide la app (LT_VARIANT, src/ai/spellGrammar.js),
// arranca el servidor recién montado con las MISMAS opciones que la app (src-tauri/src/languagetool.rs)
// y le pide, idioma a idioma, que cace una falta y que no marque una frase bien escrita.
//
// Uso:  node comprueba-corrector.mjs [carpeta del fuente] [--sidecar <carpeta languagetool>] [--variantes <fichero .js>]
// Sale con 1 si algún idioma no contesta como debe. Solo usa lo que trae Node 20.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";

const args = process.argv.slice(2);
const opcion = (nombre) => { const i = args.indexOf(nombre); return i >= 0 ? args.splice(i, 2)[1] : null; };
const sidecarDado = opcion("--sidecar");
const variantesDado = opcion("--variantes");
const fuente = path.resolve(args[0] || ".");
const SIDECAR = path.resolve(sidecarDado || path.join(fuente, "src-tauri", "resources", "languagetool"));
const VARIANTES = path.resolve(variantesDado || path.join(fuente, "src", "ai", "spellGrammar.js"));

// Una falta que cualquier diccionario caza y la misma frase bien escrita, por idioma base.
// Un idioma que la app pida y no esté aquí se comprueba solo por «contesta» y se avisa.
const FRASES = {
  es: { mal: "Esto es una prueva sencilla.", falta: "prueva", bien: "Esto es una prueba sencilla." },
  en: { mal: "This is a simpel example.", falta: "simpel", bien: "This is a simple example." },
  pt: { mal: "Este é um exemlpo simples.", falta: "exemlpo", bien: "Este é um exemplo simples." },
  fr: { mal: "Ceci est un exemmple simple.", falta: "exemmple", bien: "Ceci est un exemple simple." },
  ca: { mal: "Això és un exemmple senzill.", falta: "exemmple", bien: "Això és un exemple senzill." },
  nl: { mal: "Dit is een eenvoudig voorbeelt.", falta: "voorbeelt", bien: "Dit is een eenvoudig voorbeeld." },
  de: { mal: "Das ist ein einfaches Beispeil.", falta: "Beispeil", bien: "Das ist ein einfaches Beispiel." },
  it: { mal: "Questo è un esempio semplicce.", falta: "semplicce", bien: "Questo è un esempio semplice." },
};

const fallos = [];
const falla = (m) => { fallos.push(m); console.log(`  ✗ ${m}`); };
const bien = (m) => console.log(`  ✓ ${m}`);

// ── 1) qué idiomas pide la app ────────────────────────────────────────────────────────────────
if (!existsSync(VARIANTES)) { console.error(`No encuentro ${VARIANTES}`); process.exit(1); }
const cuerpo = /const\s+LT_VARIANT\s*=\s*\{([^}]*)\}/.exec(readFileSync(VARIANTES, "utf8"));
const variantes = cuerpo ? [...cuerpo[1].matchAll(/([A-Za-z_]+)\s*:\s*"([^"]+)"/g)].map((m) => ({ base: m[1], codigo: m[2] })) : [];
if (variantes.length === 0) {
  console.error(`No pude leer LT_VARIANT de ${VARIANTES}: sin la lista de idiomas no hay nada que comprobar, y eso es un fallo.`);
  process.exit(1);
}
console.log(`La app pide ${variantes.length} idiomas: ${variantes.map((v) => `${v.base}→${v.codigo}`).join(", ")}`);

// ── 2) lo montado ─────────────────────────────────────────────────────────────────────────────
const LT = path.join(SIDECAR, "lt");
const JAVA = [path.join(SIDECAR, "jre", "bin", "java.exe"), path.join(SIDECAR, "jre", "bin", "java")].find(existsSync);
console.log(`Corrector montado en ${SIDECAR}`);
if (!existsSync(path.join(LT, "languagetool-server.jar")) || !JAVA) {
  console.error("Falta el servidor (lt/languagetool-server.jar) o su Java (jre/bin/java): el corrector no está montado.");
  process.exit(1);
}
try {
  const montados = String(JSON.parse(readFileSync(path.join(SIDECAR, "sidecar.json"), "utf8")).languages || "").split(/\s+/).filter(Boolean);
  console.log(`Según su manifiesto lleva: ${montados.join(" ") || "(nada)"}`);
  for (const v of variantes) if (!montados.includes(v.base)) falla(`el manifiesto del corrector no trae «${v.base}», que la app pide`);
} catch (e) {
  falla(`no pude leer sidecar.json (${e.message})`);
}

// ── 3) arrancar el servidor como lo arranca la app ────────────────────────────────────────────
const puertoLibre = () => new Promise((res, rej) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); });
  s.on("error", rej);
});
const puerto = await puertoLibre();
const sep = process.platform === "win32" ? ";" : ":";
const orden = ["-Xms64m", "-Xmx768m", "-XX:+UseSerialGC", "-XX:MaxHeapFreeRatio=30", "-XX:MinHeapFreeRatio=10",
  "-cp", `languagetool-server.jar${sep}libs/*${sep}.`, "org.languagetool.server.HTTPServer", "--port", String(puerto), "--allow-origin", "*"];
let salida = "";
const hijo = spawn(JAVA, orden, { cwd: LT, stdio: ["ignore", "pipe", "pipe"] });
const apunta = (b) => { salida = (salida + b.toString()).slice(-6000); };
hijo.stdout.on("data", apunta);
hijo.stderr.on("data", apunta);
let muerto = null;
hijo.on("exit", (codigo, senal) => { muerto = `salió con ${codigo ?? senal}`; });
hijo.on("error", (e) => { muerto = `no arrancó: ${e.message}`; });
const cierra = () => { try { hijo.kill(); } catch { /* ya no está */ } };
process.on("exit", cierra);
// Antes de salir se espera a que el servidor muera de verdad: no se deja una JVM huérfana.
const salioElHijo = new Promise((r) => hijo.on("exit", r));
const termina = async (codigo) => {
  if (!muerto) {
    cierra();
    await Promise.race([salioElHijo, new Promise((r) => setTimeout(r, 8000))]);
    if (!muerto) { try { hijo.kill("SIGKILL"); } catch { /* ya no está */ } }
  }
  process.exit(codigo);
};

const pide = async (ruta, cuerpoForm, ms) => {
  const r = await fetch(`http://127.0.0.1:${puerto}${ruta}`, {
    method: cuerpoForm ? "POST" : "GET", body: cuerpoForm ? new URLSearchParams(cuerpoForm) : undefined, signal: AbortSignal.timeout(ms),
  });
  return { estado: r.status, texto: await r.text() };
};

const t0 = Date.now();
let listo = false;
while (!listo && !muerto && Date.now() - t0 < 180_000) {
  await new Promise((r) => setTimeout(r, 500));
  try { listo = (await pide("/v2/languages", null, 5000)).estado === 200; } catch { /* aún no */ }
}
if (!listo) {
  console.error(`El servidor del corrector no arrancó en ${Math.round((Date.now() - t0) / 1000)} s${muerto ? ` (${muerto})` : ""}. Lo último que dijo:\n${salida || "(nada)"}`);
  await termina(1);
}
console.log(`Servidor arriba en ${((Date.now() - t0) / 1000).toFixed(1)} s (Java: ${path.relative(SIDECAR, JAVA)})`);

// ── 4) idioma a idioma ────────────────────────────────────────────────────────────────────────
const faltasDe = (json) => (json.matches || []).filter((m) => m.rule?.issueType === "misspelling" || m.rule?.category?.id === "TYPOS");
for (const v of variantes) {
  const f = FRASES[v.base];
  const t = Date.now();
  try {
    if (muerto) throw new Error(`el servidor se cayó (${muerto})`);
    if (!f) {
      const r = await pide("/v2/check", { language: v.codigo, text: "a" }, 180_000);
      if (r.estado !== 200) throw new Error(`HTTP ${r.estado}: ${r.texto.slice(0, 160)}`);
      console.log(`  ⚠ ${v.codigo}: contesta, pero esta comprobación no tiene frase de prueba para «${v.base}»: añádela a FRASES`);
      continue;
    }
    const mal = await pide("/v2/check", { language: v.codigo, text: f.mal }, 180_000);
    if (mal.estado !== 200) throw new Error(`HTTP ${mal.estado}: ${mal.texto.slice(0, 160)}`);
    const cazadas = faltasDe(JSON.parse(mal.texto)).map((m) => f.mal.slice(m.offset, m.offset + m.length));
    if (!cazadas.includes(f.falta)) throw new Error(`no cazó la falta «${f.falta}» (marcó: ${cazadas.join(", ") || "nada"})`);
    const ok = await pide("/v2/check", { language: v.codigo, text: f.bien }, 180_000);
    if (ok.estado !== 200) throw new Error(`HTTP ${ok.estado}: ${ok.texto.slice(0, 160)}`);
    const sobran = faltasDe(JSON.parse(ok.texto)).map((m) => f.bien.slice(m.offset, m.offset + m.length));
    if (sobran.length) throw new Error(`marcó como falta lo bien escrito: ${sobran.join(", ")}`);
    bien(`${v.codigo}: caza «${f.falta}» y deja pasar la frase bien escrita (${((Date.now() - t) / 1000).toFixed(1)} s)`);
  } catch (e) {
    falla(`${v.codigo}: ${e.name === "TimeoutError" ? "no contestó en 180 s" : e.message}`);
  }
}

if (fallos.length) {
  console.error(`\nEl corrector NO contesta como debe en ${fallos.length} punto(s):\n${fallos.map((x) => `  - ${x}`).join("\n")}`);
  if (muerto) console.error(`Lo último que dijo el servidor:\n${salida}`);
  await termina(1);
}
console.log(`\nEl corrector contesta en los ${variantes.length} idiomas que la app pide.`);
await termina(0);
