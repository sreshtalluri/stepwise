import { Check, PersonStanding } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type Candidate, candidateFrame, candidates, inProgress } from "../../lib/recovery";
import { inviteForTab, preview } from "../../lib/preview";
import { clock } from "../../lib/transport";
import { sideWord } from "../../lib/dancers";
import type { Lesson } from "../LessonViewer";
import { useFrameGrabs } from "./hooks";

const missing = "Couldn’t check for other people. Try again when you’re connected.";

/** Fetch only after the learner opens the shelf. Once an addition starts,
 * continue polling behind the player, including after a reload in this tab. */
export function useRecovery(l: Lesson, open: boolean) {
  const url = "/api/jobs/" + encodeURIComponent(l.lessonId) + "/extras";
  const key = "stepwise.add." + l.lessonId;
  const enabled = !!l.recoverDancer;
  const [rows, setRows] = useState<Candidate[] | null>(null);
  const [watch, setWatch] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [version, update] = useState(0);
  const sending = useRef(false);
  const job = rows?.find((row) => row.id === watch);
  const refresh = () => update((v) => v + 1);
  function remember(id: number | null) {
    setWatch(id);
    try {
      if (id == null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, String(id));
    } catch { /* a denied store still allows in-page progress */ }
  }
  useEffect(() => {
    if (!enabled) return;
    try {
      const id = sessionStorage.getItem(key);
      if (id != null && Number.isSafeInteger(+id)) setWatch(+id);
    } catch { /* optional resume */ }
  }, [enabled, key]);

  useEffect(() => {
    if (!enabled || (!open && watch == null)) return;
    const ctrl = new AbortController();
    let timer = 0;
    const read = async (attempt = 0) => {
      try {
        const res = await fetch(url, { signal: ctrl.signal, cache: "no-store" });
        if (ctrl.signal.aborted) return;
        if (res.status === 410) {
          remember(null);
          setRows([]);
          setError("This lesson has been removed.");
          return;
        }
        if (!res.ok) throw new Error();
        const items = candidates(await res.json());
        if (ctrl.signal.aborted) return;
        setOffline(false);
        setRows(items);
        const active = items.find(inProgress);
        const requested = items.find((row) => row.id === watch);
        if (active && watch == null) remember(active.id);
        else if (active) timer = window.setTimeout(read, 4000);
        else if (watch != null && (!requested || requested.status === "available" ||
                  (requested.status === "added" && l.cast.ids.includes(watch)))) remember(null);
      } catch {
        if (ctrl.signal.aborted) return;
        setOffline(true);
        if (attempt < 4) timer = window.setTimeout(() => void read(attempt + 1), 2000 * 2 ** attempt);
      }
    };
    const reconnect = () => { clearTimeout(timer); void read(); };
    window.addEventListener("online", reconnect);
    void read();
    return () => { ctrl.abort(); clearTimeout(timer); window.removeEventListener("online", reconnect); };
  }, [enabled, url, open, watch, version, l.cast.ids]);

  async function submit(row: Candidate, code: string, close: () => void) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      if (row.status === "added") {
        if (l.cast.ids.includes(row.id)) l.chooseDancer(row.id);
        else if (!await l.recoverDancer?.(row.id)) {
          setError("The new view hasn’t loaded yet. Try opening the dancer again.");
          return;
        }
        remember(null);
        close();
        return;
      }
      const res = await fetch(url + "/" + row.id, {
        method: "POST", headers: preview ? { "X-Invite-Code": code.trim() } : {},
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.id !== row.id) {
        const message = data?.detail?.error?.message ?? data?.detail;
        setError(typeof message === "string" ? message : "Couldn’t add this dancer. Try again.");
        if (res.status === 409) refresh();
        return;
      }
      if (preview) inviteForTab(code.trim());
      setRows((current) => current?.map((person) => person.id !== row.id ? person :
        { ...person, status: data.status === "added" ? "added" : "queued", message: undefined }) ?? null);
      remember(row.id);
      refresh();
    } catch {
      setError("Couldn’t confirm the request. Check its progress before trying again.");
      refresh();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  const notice = watch == null ? "" : offline ? "Check dancer progress" :
    job?.status === "added" ? "New dancer ready" : job?.status === "failed" ? "Dancer needs attention" : "Adding dancer…";
  return { rows, notice, error, retry: refresh, offline, busy, submit, watch };
}

export function Recovery({ l, state, close }: { l: Lesson; state: ReturnType<typeof useRecovery>; close: () => void }) {
  const { rows, offline, notice, error, retry, busy, submit, watch } = state;
  const [chosen, setChosen] = useState<number | null>(null);
  const [code, setCode] = useState("");
  const [limit, setLimit] = useState(8);
  useEffect(() => { if (preview) setCode(inviteForTab()); }, []);
  const people = (rows ?? []).filter((r) => !l.cast.ids.includes(r.id));
  const waiting = people.find(inProgress);
  const pick = waiting ?? people.find((r) => r.id === (chosen ?? watch)) ?? people[0];
  const visible = people.slice(0, limit);
  if (pick && !visible.includes(pick)) visible.push(pick);
  const frames = visible.map(candidateFrame);
  const images = useFrameGrabs(l.videoUrl, frames, visible.length > 0);
  const ready = pick?.status === "added";
  return <div className="st-fields">
    {offline && <><p role="alert">{missing}</p><button className="st-soft" onClick={retry}>Check again</button></>}
    {error && <p role="alert">{error}</p>}
    {!rows && !offline && <p role="status">Looking for other people…</p>}
    {rows && !pick && !error && <p role="status">No other clear tracks were found. You can still learn from the full video.</p>}
    {pick && <>
      <p>These people weren’t counted as dancers. Pick someone only if they’re part of the dance.</p>
      <div className="st-people">
        {visible.map((row, i) => {
          const { t, box } = frames[i];
          const side = sideWord(l.mirrored ? { ...box, x: 1-box.x-box.width } : box);
          return <button key={row.id} className="st-person" aria-pressed={pick.id === row.id}
            disabled={busy || !!waiting} onClick={() => setChosen(row.id)}>
            <span className="st-shot">
              {images[i] ? <img alt="" src={images[i]!} style={{transform: l.mirrored ? "scaleX(-1)" : undefined}}/> :
                images[i] === null ? <PersonStanding/> : "Loading…"}
              {pick.id === row.id && <i><Check size={15}/></i>}
            </span>
            <span><b>Person {people.indexOf(row)+1}</b><small>{side} · {clock(t, true)}</small>
              <small>{row.status === "added" ? "Ready" : row.seconds_on_screen != null ? row.seconds_on_screen + "s visible" : ""}</small></span>
          </button>;
        })}
      </div>
      {people.length > visible.length && <button className="st-soft" onClick={() => setLimit(limit + 8)}>Show more</button>}
      {waiting ? <p role="status">{notice || "Adding dancer…"} Keep practicing while we build their view.</p> : <>
        {pick.message && <p role="alert">{pick.message}</p>}
        {(pick.retryable !== false || ready) && <>
          {!ready && <p>Adding this dancer builds a 3D view and updates the lesson for everyone with the link.</p>}
          {preview && !ready && <label className="st-recovery-code">Preview invite code
            <input type="password" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)}/>
          </label>}
          <button className="st-action" disabled={busy || (preview && !ready && !code.trim())}
            onClick={() => void submit(pick, code, close)}>
            {busy ? "Working…" : ready ? "Practice with this dancer" :
              pick.status === "failed" ? "Try adding again" : "Add this dancer"}
          </button>
        </>}
      </>}
    </>}
    <button className="st-soft" onClick={close}>Keep practicing</button>
  </div>;
}
