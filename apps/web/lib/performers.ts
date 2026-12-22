import type { Detections } from "./flow";
import { jointWorldPosition } from "./footContact";
import { type MotionResult, projectToFrameNorm } from "./motion";
import { lookupJoint } from "./regions";

export type Dancer = Detections["dancers"][number];
export type Pose = Dancer["points"][number];
export interface Routine {
  lead: number;
  members: number[];
}
export interface Cast {
  routines: Routine[];
  ids: number[];
}
export interface Portrait {
  time: number;
  /** Normalized bounds of the selected performer, on the original video. */
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Track ids are stable across the early detector pass and final meshes.
 * A legacy lesson can have neither a sidecar nor a routine map. Unknown
 * members stay individually selectable. Never infer a match by screen order. */
export function castOf(doc: MotionResult | null, detections?: Detections | null): Cast {
  const ids = new Set([...doc?.persons.map((p) => p.track_id) ?? [], ...detections?.dancers.map((d) => d.id) ?? []]);
  const routines: Routine[] = [];
  const seen = new Set<number>();
  for (const group of detections?.routines ?? []) {
    if (!ids.has(group.lead) || seen.has(group.lead)) continue;
    const members = [group.lead, ...group.members].filter((id) => {
      if (!ids.has(id) || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    routines.push({ lead: group.lead, members });
  }
  for (const id of ids) if (!seen.has(id)) routines.push({ lead: id, members: [id] });
  return { routines, ids: routines.flatMap((r) => r.members) };
}

const COCO = [
  "head", "", "", "", "", "left_shoulder", "right_shoulder", "left_elbow", "right_elbow",
  "left_wrist", "right_wrist", "left_hip", "right_hip", "left_knee", "right_knee",
  "left_ankle", "right_ankle",
];

/** For pre-sidecar lessons project only observed joints from the selected
 * 3D track. Downsample long files before walking joint chains on the phone. */
export function projectedTrack(doc: MotionResult, index: number): Detections | null {
  const person = doc.persons[index];
  if (!person || doc.sample_times_s.length < 2) return null;
  const lookup = new Map(doc.joint_hierarchy.joints.map((j) => [j.name, j.index]));
  const joints = COCO.map((name) => name ? lookupJoint(lookup, name) : undefined);
  const stride = Math.max(1, Math.ceil(doc.sample_times_s.length / 1600));
  const times: number[] = [];
  const points: Dancer["points"] = [];
  for (let i = 0; i < doc.sample_times_s.length; i += stride) {
    times.push(doc.sample_times_s[i]);
    points.push(joints.map((j) => {
      if (j == null || person.samples[i]?.joints[j]?.visibility !== "observed") return null;
      const p = projectToFrameNorm(doc, jointWorldPosition(doc, index, i, j));
      return p && Number.isFinite(p.x + p.y) ? [p.x, p.y] as [number, number] : null;
    }));
  }
  return {
    times, fps: (times.length - 1) / (times.at(-1)! - times[0]),
    width: doc.source_video.width_px, height: doc.source_video.height_px,
    dancers: [{ id: person.track_id, points }],
  };
}

export function boundsAt(pose: Pose, time: number): Portrait | null {
  const points = pose?.filter((p): p is [number, number] => !!p && Number.isFinite(p[0] + p[1]));
  if (!points || points.length < 5) return null;
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const left = Math.max(0, Math.min(...xs));
  const top = Math.max(0, Math.min(...ys));
  const width = Math.min(1, Math.max(...xs)) - left;
  const height = Math.min(1, Math.max(...ys)) - top;
  if (height < 0.035 || width < 0.01) return null;
  return { time, x: left, y: top, width, height };
}

/** Prefer a sharp, large, unobscured moment. Choosing one sample for the
 * whole group leaves late entrances blank and puts crossing dancers in the
 * same crop. Score up to 48 candidate moments per dancer instead. */
export function portraits(det: Detections): Map<number, Portrait> {
  const out = new Map<number, Portrait>();
  const best = new Map<number, number>();
  const stride = Math.max(1, Math.floor(det.times.length / 48));
  for (let i = 0; i < det.times.length; i += stride) {
    const visible = det.dancers.map((d) => ({ id: d.id, b: boundsAt(d.points[i], det.times[i]) }));
    for (const { id, b } of visible) {
      if (!b) continue;
      const cx = b.x + b.width * 0.5;
      const cy = b.y + b.height * 0.5;
      let separation = 1;
      for (const other of visible) {
        if (other.id === id || !other.b) continue;
        const d = Math.hypot((cx - other.b.x - other.b.width / 2) * det.width / det.height, cy - other.b.y - other.b.height / 2);
        separation = Math.min(separation, d / Math.max(0.01, 0.4 * b.height));
      }
      const score = b.height * (0.3 + 0.7 * separation) * (b.y > 0.025 ? 1 : 0.8);
      if (score > (best.get(id) ?? 0)) {
        out.set(id, b);
        best.set(id, score);
      }
    }
  }
  return out;
}

/** One long-lived selection for a lesson. Keep the prior person_N format. */
export function readDancer(id: string): number | null {
  try {
    const raw = localStorage.getItem("stepwise.lesson-dancer.v1." + id);
    const match = raw?.match(/^person_(\d+)$/);
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}
