import { call, readText, type Fleet } from "./fleet.ts";
import { archiveDirOf, type Gara, MAIN_SPRITE, parseGara } from "./gara.ts";
import { parseState, type RoutineState } from "./routine-state.ts";
import { isObj } from "./workflow.ts";

/** A JSON object, or an empty one when the text is missing or is not one. */
export const parseObject = (text: string | null): Record<string, unknown> => {
  if (text === null) return {};
  try {
    const v: unknown = JSON.parse(text);
    return isObj(v) ? v : {};
  } catch {
    return {};
  }
};

export interface Archive {
  dir: string;
  gara: Gara;
  /** The gara's `gara.json`. */
  meta: Record<string, unknown>;
  state: RoutineState;
  ended: boolean;
}

/** A gara's archive on the main Sprite: its config, its `gara.json` and the routine's state. */
export async function readArchive(
  fleet: Fleet,
  name: string,
): Promise<Archive> {
  const dir = archiveDirOf(name);
  const read = (file: string) => readText(fleet, MAIN_SPRITE, `${dir}/${file}`);
  const [config, metaText, stateText] = await Promise.all([
    read("gara.yaml"),
    read("gara.json"),
    read("state.json"),
  ]);
  if (config === null) throw new Error(`${MAIN_SPRITE} has no gara ${name}`);
  const meta = parseObject(metaText);
  return {
    dir,
    gara: parseGara(config),
    meta,
    state: parseState(stateText ?? "{}"),
    ended: (meta["ended_at"] ?? null) !== null,
  };
}

/** Every gara on the main Sprite: each folder under `gare/` that holds a gara config. */
export async function listGare(fleet: Fleet): Promise<string[]> {
  const out = await call(
    fleet,
    MAIN_SPRITE,
    'shopt -s nullglob; for dir in gare/*/; do if [ -f "$dir/gara.yaml" ]; then basename "$dir"; fi; done',
  );
  return out.split("\n").filter((name) => name !== "");
}
