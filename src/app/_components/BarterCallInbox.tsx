"use client";

// The RING LISTENER for Barter / Trade calls (migration 0054, a localhost test). Mount it ONCE on any page
// where a person should be able to receive calls; for now only the barter page does, and a layout can
// hold it later without changes.
//
// How it works:
//   * It asks the database for the person's private ring topic (get_my_barter_ring_topic). That answers
//     NULL when calls are switched off or the person isn't opted in to Barter / Trade, and then this
//     component does nothing at all (no connection is opened).
//   * Only the DATABASE can broadcast on a ring topic (there is no insert policy), so every "incoming"
//     push has passed start_barter_call's checks: the switch, a real match, busy and the rate limit.
//     We still re-check its shape (parseIncomingCall) before showing anything.
//   * A ringing call opens an alert dialog with Accept, Accept with video and Decline. It closes itself
//     when the caller cancels, an admin switches calls off, or 30 seconds pass (each confirmed with the
//     database first, because only the database's word counts).
//   * Accepting hands the call to BarterCallPanel, which answers it and connects.
//   * `names` maps a handle to the display name the page already shows (the barter page passes its match
//     list). On a page without one, the caller's handle is shown instead.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { answerBarterCall } from "@/app/barter-actions";
import {
  BARTER_RING_TIMEOUT_SECONDS,
  END_REASON_WORDS,
  parseCallEvent,
  parseCallRecord,
  parseIncomingCall,
  parseRingTopic,
  type IncomingCall,
} from "@/lib/barter-call";
import BarterCallPanel from "./BarterCallPanel";

// One shared empty map, so a page that passes no names doesn't hand us a new object on every render.
const NO_NAMES: Record<string, string> = {};

export default function BarterCallInbox({ names = NO_NAMES }: { names?: Record<string, string> }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [ringing, setRinging] = useState<IncomingCall | null>(null);
  // The call the person accepted (with or without their camera), handed to the panel.
  const [accepted, setAccepted] = useState<{ call: IncomingCall; video: boolean } | null>(null);
  // A short note after a ring ended without an answer ("Missed call from Ana").
  const [note, setNote] = useState<string | null>(null);
  const ringingRef = useRef<IncomingCall | null>(null);
  const busyRef = useRef(false); // a call is open in the panel: ignore new rings (the database refuses them anyway)

  // Kept in a ref so a new name list never makes the listener leave and rejoin its topic.
  const namesRef = useRef(names);
  useEffect(() => {
    namesRef.current = names;
  }, [names]);
  // Two lookups of the same map: `nameFor` (the ref) inside the listener's effect, `displayName` (the prop) while drawing.
  const nameFor = useCallback((handle: string) => (Object.hasOwn(namesRef.current, handle) ? namesRef.current[handle] : handle), []);
  const displayName = (handle: string) => (Object.hasOwn(names, handle) ? names[handle] : handle);

  const stopRinging = useCallback((noteText: string | null) => {
    ringingRef.current = null;
    setRinging(null);
    setNote(noteText);
    dialogRef.current?.close();
  }, []);

  // Listen on the ring topic while the page is open.
  useEffect(() => {
    const supabase = createClient();
    let closed = false;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let timer: number | null = null;

    // Is the ringing call really over? Ask the database (which also turns a long ring into "missed").
    const confirmOver = async (callId: string) => {
      const { data, error } = await supabase.rpc("get_barter_call", { p_call_id: callId });
      const record = error ? null : parseCallRecord(data);
      const current = ringingRef.current;
      if (closed || !current || current.callId !== callId) return;
      if (!record || record.status === "ended") {
        const why = record?.endReason === "switched_off" ? END_REASON_WORDS.switched_off : `Missed call from ${nameFor(current.fromHandle)}`;
        stopRinging(why);
      }
    };

    (async () => {
      const { data, error } = await supabase.rpc("get_my_barter_ring_topic");
      const topic = error ? null : parseRingTopic(data);
      if (closed || !topic) return; // calls are off, or this person isn't on Barter / Trade
      await supabase.realtime.setAuth();
      if (closed) return;
      channel = supabase
        .channel(topic, { config: { private: true } })
        .on("broadcast", { event: "incoming" }, ({ payload }) => {
          const call = parseIncomingCall(payload);
          if (!call || busyRef.current || ringingRef.current) return;
          ringingRef.current = call;
          setNote(null);
          setRinging(call);
          if (timer !== null) window.clearTimeout(timer);
          timer = window.setTimeout(() => void confirmOver(call.callId), (BARTER_RING_TIMEOUT_SECONDS + 2) * 1000);
        })
        .on("broadcast", { event: "ended" }, ({ payload }) => {
          const event = parseCallEvent("ended", payload);
          if (event && ringingRef.current?.callId === event.callId) void confirmOver(event.callId);
        })
        .subscribe();
    })();

    return () => {
      closed = true;
      if (timer !== null) window.clearTimeout(timer);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [nameFor, stopRinging]);

  // Open the alert dialog when a call rings (focus moves to it, so keyboard and screen-reader users hear it).
  useEffect(() => {
    const dialog = dialogRef.current;
    if (ringing && dialog && !dialog.open) dialog.showModal();
  }, [ringing]);

  function accept(video: boolean) {
    const call = ringingRef.current;
    if (!call) return;
    busyRef.current = true;
    ringingRef.current = null;
    setRinging(null);
    dialogRef.current?.close();
    setAccepted({ call, video });
  }

  async function decline() {
    const call = ringingRef.current;
    if (!call) return;
    stopRinging(null);
    await answerBarterCall(call.callId, false);
  }

  return (
    <>
      {/* After a ring that nobody answered: a short note in words, announced politely. */}
      <p role="status" aria-live="polite" className="m-0 mb-6 empty:hidden">
        {note}
      </p>

      <dialog
        ref={dialogRef}
        role="alertdialog"
        aria-labelledby={titleId}
        // Escape (or closing the dialog any other way) while it rings counts as Decline.
        onCancel={(e) => {
          e.preventDefault();
          void decline();
        }}
        className="m-auto w-[calc(100%-2rem)] max-w-lg border-2 border-line bg-page p-0 text-left text-fg backdrop:bg-black/60"
      >
        {ringing && (
          // Roomy on purpose (owner, Dec 22 2026), like the call panel.
          <div className="space-y-6 p-6 sm:p-10">
            <h2 id={titleId} className="m-0 text-2xl">
              Incoming call
            </h2>
            <p className="m-0 text-lg leading-relaxed">
              {displayName(ringing.fromHandle)} is calling you{ringing.video ? " and would like video" : ""}.
            </p>
            <div className="flex flex-wrap gap-4 pt-2">
              <button type="button" className="btn" onClick={() => accept(false)}>
                Accept
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => accept(true)}>
                Accept with video
              </button>
              <button type="button" className="btn-danger" onClick={() => void decline()}>
                Decline
              </button>
            </div>
          </div>
        )}
      </dialog>

      {accepted && (
        <BarterCallPanel
          mode="incoming"
          call={accepted.call}
          video={accepted.video}
          name={displayName(accepted.call.fromHandle)}
          onClose={() => {
            busyRef.current = false;
            setAccepted(null);
          }}
        />
      )}
    </>
  );
}
