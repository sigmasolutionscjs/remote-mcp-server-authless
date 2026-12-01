import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// Pega entre las comillas el enlace HTTPS publicado como CSV en Google Sheets.
const VACANTES_CSV_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vR8R-YrneicsTzj5uH92pyXGliF9ipNM2_gOd-AU_1V5xFK7NjqFlM-MDHLoZSWckYYp2tObLisuGBf/pub?gid=1425123633&single=true&output=csv";
const MAX_RESULTS = 20;
const COLUMNS = ["puesto", "especialidad", "ubicacion", "estatus", "requisitos", "enlace"] as const;

type Vacancy = Record<(typeof COLUMNS)[number], string>;

function normalize(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"') {
      if (quoted && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (!quoted && character === ",") {
      row.push(field);
      field = "";
    } else if (!quoted && (character === "\r" || character === "\n")) {
      rows.push([...row, field]);
      row = [];
      field = "";
      if (character === "\r" && text[index + 1] === "\n") index += 1;
    } else {
      field += character;
    }
  }

  if (quoted) throw new Error("CSV con comillas sin cerrar.");
  if (row.length || field) rows.push([...row, field]);
  return rows;
}

function readVacancies(csv: string): Vacancy[] {
  const [header = [], ...rows] = parseCsv(csv);
  const headings = header.map(normalize);
  const positions = COLUMNS.map((column) => headings.indexOf(column));
  if (positions.includes(-1)) throw new Error("Faltan encabezados de vacantes.");

  return rows
    .filter((row) => row.some((value) => value.trim()))
    .map((row) => {
      if (row.length !== headings.length) throw new Error("Fila CSV incompleta.");
      return Object.fromEntries(
        COLUMNS.map((column, index) => [column, row[positions[index]].trim()]),
      ) as Vacancy;
    });
}

function toolError(text: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text }],
  };
}

function createServer() {
  const server = new McpServer({ name: "AVIA Vacantes", version: "1.0.0" });

  server.registerTool(
    "buscar_vacantes",
    {
      description: "Consulta vacantes abiertas de Sigma Solutions Aviación. Usa los filtros disponibles. Si la fuente falla, indica que la disponibilidad no se pudo confirmar.",
      inputSchema: z.object({
        especialidad: z.string().trim().max(100).optional()
          .describe("Especialidad técnica, por ejemplo Aviónica, Estructuras o Motor y Planeador."),
        ubicacion: z.string().trim().max(100).optional()
          .describe("Ciudad o estado, por ejemplo Arizona."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ especialidad = "", ubicacion = "" }) => {
      if (!VACANTES_CSV_URL) return toolError("La fuente de vacantes aún no está configurada.");

      try {
        const url = new URL(VACANTES_CSV_URL);
        if (url.protocol !== "https:") throw new Error("La fuente debe usar HTTPS.");
        const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (!response.ok) throw new Error("La fuente de vacantes no está disponible.");

        const wantedSpecialty = normalize(especialidad);
        const wantedLocation = normalize(ubicacion);
        const matches = readVacancies(await response.text()).filter((vacancy) =>
          vacancy.puesto &&
          ["abierta", "abierto"].includes(normalize(vacancy.estatus)) &&
          normalize(vacancy.especialidad).includes(wantedSpecialty) &&
          normalize(vacancy.ubicacion).includes(wantedLocation),
        );

        const result = {
          coincidencias: matches.length,
          vacantes: matches.slice(0, MAX_RESULTS),
          mensaje: matches.length === 0
            ? "No se encontraron vacantes abiertas para esos filtros en la hoja de Sigma."
            : matches.length > MAX_RESULTS
              ? "Se muestran las primeras 20 vacantes. Agrega filtros para acotar la búsqueda."
              : "Vacantes abiertas en la hoja de Sigma.",
        };

        return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
      } catch {
        return toolError("No se pudo consultar la hoja de Sigma. La disponibilidad de vacantes no se pudo confirmar.");
      }
    },
  );

  return server;
}

const handler = createMcpHandler(createServer);

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
