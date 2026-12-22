"use client";

// The CALL PANEL of a Barter / Trade match (migration 0054, a localhost test behind an admin switch). One
// component for both sides of a call: the person calling (opened from the "Call" button) and the person
// being called (opened by the ring listener once they press Accept).
//
// How a call works, step by step:
//   1. Microphone (and camera, if chosen) first. The browser asks for permission after the person's click,
//      and we never switch the camera on without being asked to.
//   2. The CALLER asks the database to start the call (startBarterCall). The database checks the switch,
//      the match, busy and the rate limit, then rings the other person on their private ring topic.
//      The CALLEE answers through answerBarterCall.
//   3. Both join the call's PRIVATE Realtime topic `barter-call:<call_id>`, the only barter topic where
//      browsers may broadcast, and only the call's two members. There the browsers swap the WebRTC setup
//      data ("signals"): the callee says `ready`, the caller sends an offer, the callee an answer, and both
//      send network candidates.
//   4. The audio and video then flow DIRECTLY between the two browsers (RTCPeerConnection with no
//      STUN/TURN servers: fine on one computer or one local network, which is all this test needs).
//
// Safety and privacy notes:
//   * Every signal comes from the other person's browser, so it is read with parseSignal (exact fields,
//     size limits) and only ever handed to RTCPeerConnection. Nothing from it is shown on screen.
//   * "Ended" can arrive from the database or from the other browser. Either way we ask the database
//     (get_barter_call) before believing it, because a member could fake one on their own call topic.
//   * Both sides use the "perfect negotiation" pattern (the callee is the polite side), so turning a camera
//     on or off mid-call, which needs a new offer, works even if both people do it at the same moment.
//   * Leaving the panel (Hang up, closing the page) always tells the database the call is over.
//   * Known limit of the test: a direct connection shows each side the other's IP address. See the
//     migration's header for why that blocks production.
import { useCallback, useEffect, useId, useReducer, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/client";
import { answerBarterCall, endBarterCall, startBarterCall } from "@/app/barter-actions";
import {
  BARTER_RING_TIMEOUT_SECONDS,
  END_REASON_WORDS,
  IDLE,
  barterCallError,
  callReducer,
  callStatusWords,
  callTopic,
  parseCallEvent,
  parseCallRecord,
  parseSignal,
  type IncomingCall,
  type LocalEndReason,
  type Signal,
} from "@/lib/barter-call";

type Props =
  | { mode: "outgoing"; handle: string; name: string; onClose: () => void }
  | { mode: "incoming"; call: IncomingCall; video: boolean; name: string; onClose: () => void };

export default function BarterCallPanel(props: Props) {
  const { name, onClose } = props;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  const [state, dispatch] = useReducer(callReducer, IDLE);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [muted, setMuted] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [remoteVideo, setRemoteVideo] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  // The call's moving parts live in refs: they change many times a second (signals, tracks) and must not
  // re-render the panel, and the cleanup code needs the latest values.
  const supabaseRef = useRef<ReturnType<typeof createClient> | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const callIdRef = useRef<string | null>(null);
  const politeRef = useRef(false); // the callee gives way when both sides send an offer at once
  const negotiateRef = useRef(false); // false until the first offer may be made (caller: `ready` arrived)
  const makingOfferRef = useRef(false);
  const ignoreOfferRef = useRef(false);
  const overRef = useRef(false); // the call is finished: ignore anything that still arrives
  const queueRef = useRef<Promise<void>>(Promise.resolve()); // signals are handled one at a time, in order
  const ringTimerRef = useRef<number | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const localVideoRef = useRef<HTMLVideoElement>(null);

  const supabase = useCallback(() => (supabaseRef.current ??= createClient()), []);

  // Sends one signal to the other browser on the call topic.
  const send = useCallback((signal: Signal) => {
    void channelRef.current?.send({ type: "broadcast", event: "signal", payload: signal });
  }, []);

  // Shows (or hides) our own camera preview.
  const showLocalPreview = useCallback(() => {
    if (localVideoRef.current) localVideoRef.current.srcObject = localStreamRef.current;
  }, []);

  // Stops everything this browser holds: microphone and camera lights go off, the connection closes and
  // the topic is left. Safe to call more than once.
  const teardown = useCallback(() => {
    if (ringTimerRef.current !== null) window.clearTimeout(ringTimerRef.current);
    ringTimerRef.current = null;
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    pcRef.current?.close();
    pcRef.current = null;
    if (channelRef.current) void supabase().removeChannel(channelRef.current);
    channelRef.current = null;
    setRemoteVideo(false);
    setCameraOn(false);
  }, [supabase]);

  // The call is over, for `reason`. `tellOthers` = we are the ones ending it, so tell the other browser
  // (fast) and the database (the record, and its "ended" push).
  const finish = useCallback(
    (reason: LocalEndReason, tellOthers: boolean) => {
      if (overRef.current) return;
      overRef.current = true;
      const callId = callIdRef.current;
      if (tellOthers && callId) {
        send({ kind: "hangup" });
        void endBarterCall(callId);
      }
      dispatch({ type: "ended", callId: null, reason });
      teardown();
    },
    [send, teardown],
  );

  // Someone says the call ended (the database's push, the other browser's `hangup`, or our ring timer).
  // Ask the database, which also turns a call that rang too long into "missed", and only then believe it.
  const confirmEnded = useCallback(async () => {
    const callId = callIdRef.current;
    if (!callId || overRef.current) return;
    const { data, error: rpcError } = await supabase().rpc("get_barter_call", { p_call_id: callId });
    const record = rpcError ? null : parseCallRecord(data);
    if (!record) finish("failed", true);
    else if (record.status === "ended" && record.endReason) finish(record.endReason, false);
  }, [finish, supabase]);

  // Adds our microphone (and camera) to the connection. On the caller this triggers the first offer.
  const addLocalTracks = useCallback((pc: RTCPeerConnection) => {
    const stream = localStreamRef.current;
    if (!stream) return;
    for (const track of stream.getTracks()) {
      if (!pc.getSenders().some((s) => s.track === track)) pc.addTrack(track, stream);
    }
  }, []);

  // Recomputes "does the other person's video show?" (their camera may be switched on and off mid-call).
  const updateRemoteVideo = useCallback(() => {
    const stream = remoteStreamRef.current;
    setRemoteVideo(!!stream && stream.getVideoTracks().some((t) => t.readyState === "live" && !t.muted));
  }, []);

  // One signal from the other browser (already shape-checked). The perfect negotiation pattern:
  // https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Perfect_negotiation
  const onSignal = useCallback(
    async (signal: Signal) => {
      const pc = pcRef.current;
      if (!pc || overRef.current) return;
      switch (signal.kind) {
        case "ready":
          // The callee is listening with their microphone on: the caller may now offer.
          if (!politeRef.current && !negotiateRef.current) {
            negotiateRef.current = true;
            if (callIdRef.current) dispatch({ type: "answered", callId: callIdRef.current });
            addLocalTracks(pc); // fires `negotiationneeded`, which sends the offer
          }
          return;
        case "hangup":
          await confirmEnded();
          return;
        case "offer":
        case "answer": {
          const collision = signal.kind === "offer" && (makingOfferRef.current || pc.signalingState !== "stable");
          ignoreOfferRef.current = !politeRef.current && collision;
          if (ignoreOfferRef.current) return;
          await pc.setRemoteDescription({ type: signal.kind, sdp: signal.sdp });
          if (signal.kind === "offer") {
            // The callee's first offer: now add our own microphone (and camera) to the answer.
            if (!negotiateRef.current) {
              negotiateRef.current = true;
              addLocalTracks(pc);
            }
            await pc.setLocalDescription();
            const d = pc.localDescription;
            if (d) send({ kind: "answer", sdp: d.sdp });
          }
          return;
        }
        case "candidate":
          try {
            await pc.addIceCandidate({ candidate: signal.candidate, sdpMid: signal.sdpMid, sdpMLineIndex: signal.sdpMLineIndex });
          } catch {
            // A candidate for an offer we chose to ignore is expected to fail; anything else shows up as a failed connection.
          }
      }
    },
    [addLocalTracks, confirmEnded, send],
  );

  // Creates the connection and joins the call topic. `polite` = we are the callee.
  const joinCall = useCallback(
    async (callId: string, polite: boolean) => {
      const topic = callTopic(callId);
      if (!topic) return finish("failed", true);
      politeRef.current = polite;

      // No ICE servers: only addresses on this computer or local network are tried (see the header).
      const pc = new RTCPeerConnection({ iceServers: [] });
      pcRef.current = pc;
      const remote = new MediaStream();
      remoteStreamRef.current = remote;
      if (remoteAudioRef.current) remoteAudioRef.current.srcObject = remote;
      if (remoteVideoRef.current) remoteVideoRef.current.srcObject = remote;

      pc.onicecandidate = ({ candidate }) => {
        if (candidate) send({ kind: "candidate", candidate: candidate.candidate, sdpMid: candidate.sdpMid, sdpMLineIndex: candidate.sdpMLineIndex });
      };
      pc.ontrack = ({ track }) => {
        if (!remote.getTracks().includes(track)) remote.addTrack(track);
        track.onmute = updateRemoteVideo;
        track.onunmute = updateRemoteVideo;
        track.onended = () => {
          remote.removeTrack(track);
          updateRemoteVideo();
        };
        updateRemoteVideo();
        // `autoPlay` alone doesn't start an element whose stream was still EMPTY when it was attached, so start
        // playback now that a track is here. (Allowed: the person clicked Call or Accept on this page.)
        void remoteAudioRef.current?.play().catch(() => undefined);
        if (track.kind === "video") void remoteVideoRef.current?.play().catch(() => undefined);
      };
      pc.onnegotiationneeded = async () => {
        if (!negotiateRef.current || overRef.current) return;
        try {
          makingOfferRef.current = true;
          await pc.setLocalDescription();
          const d = pc.localDescription;
          if (d && d.type === "offer") send({ kind: "offer", sdp: d.sdp });
        } catch {
          // The connection closed while we were offering; nothing to do.
        } finally {
          makingOfferRef.current = false;
        }
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "connected") dispatch({ type: "connected", at: Date.now() });
        else if (pc.connectionState === "failed") finish("failed", true);
      };

      // Private topics check the signed-in user's token against the policy on realtime.messages.
      await supabase().realtime.setAuth();
      if (overRef.current) return;
      const channel = supabase()
        .channel(topic, { config: { private: true } })
        .on("broadcast", { event: "signal" }, ({ payload }) => {
          const signal = parseSignal(payload);
          if (signal) queueRef.current = queueRef.current.then(() => onSignal(signal)).catch(() => undefined);
        })
        .on("broadcast", { event: "answered" }, ({ payload }) => {
          const event = parseCallEvent("answered", payload);
          if (event && event.callId === callIdRef.current) dispatch({ type: "answered", callId: event.callId });
        })
        .on("broadcast", { event: "ended" }, ({ payload }) => {
          const event = parseCallEvent("ended", payload);
          if (event && event.callId === callIdRef.current) void confirmEnded();
        })
        .subscribe((status) => {
          if (overRef.current) return;
          if (status === "SUBSCRIBED") {
            // The callee says it is ready (again after a reconnect; the caller ignores repeats).
            if (polite) send({ kind: "ready" });
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
            // Refused (the call ended, or calls were switched off) or the connection dropped: ask the database.
            void confirmEnded();
          }
        });
      channelRef.current = channel;
    },
    [confirmEnded, finish, onSignal, send, supabase, updateRemoteVideo],
  );

  // Microphone, plus camera when asked. Returns false (and says so) when the browser refuses.
  async function getMedia(video: boolean): Promise<boolean> {
    try {
      localStreamRef.current = await navigator.mediaDevices.getUserMedia({ audio: true, video });
      setCameraOn(video);
      showLocalPreview();
      return true;
    } catch {
      setError(END_REASON_WORDS.no_media);
      return false;
    }
  }

  // ---------- The caller ----------
  async function startOutgoing(video: boolean) {
    if (props.mode !== "outgoing" || starting) return;
    setStarting(true);
    setError(null);
    if (!(await getMedia(video))) {
      setStarting(false);
      return;
    }
    const result = await startBarterCall(props.handle, video);
    setStarting(false);
    if (!result.ok) {
      localStreamRef.current?.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
      setCameraOn(false);
      setError(barterCallError(result.error));
      return;
    }
    callIdRef.current = result.callId;
    overRef.current = false;
    dispatch({ type: "dialled", callId: result.callId });
    // If nobody answers, the database turns the call into "missed" after 30 seconds; ask a moment later.
    ringTimerRef.current = window.setTimeout(() => void confirmEnded(), (BARTER_RING_TIMEOUT_SECONDS + 2) * 1000);
    await joinCall(result.callId, false);
  }

  // ---------- The callee (the panel opens right after Accept) ----------
  const incomingStarted = useRef(false);
  useEffect(() => {
    if (props.mode !== "incoming" || incomingStarted.current) return;
    incomingStarted.current = true;
    const { call, video } = props;
    callIdRef.current = call.callId;
    dispatch({ type: "ring", call });
    void (async () => {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video });
      } catch {
        // No microphone: say no, so the caller isn't left waiting.
        void answerBarterCall(call.callId, false);
        overRef.current = true;
        dispatch({ type: "ended", callId: call.callId, reason: "no_media" });
        return;
      }
      localStreamRef.current = stream;
      setCameraOn(video);
      showLocalPreview();
      const result = await answerBarterCall(call.callId, true);
      if (!result.ok || result.result !== "answered") {
        stream.getTracks().forEach((t) => t.stop());
        localStreamRef.current = null;
        setCameraOn(false);
        overRef.current = true;
        if (!result.ok) setError(barterCallError(result.error));
        dispatch({ type: "ended", callId: call.callId, reason: !result.ok && result.error === "gone" ? "missed" : "failed" });
        return;
      }
      dispatch({ type: "accepted" });
      await joinCall(call.callId, true);
    })();
  }, [props, joinCall, showLocalPreview]);

  // ---------- Controls ----------
  function toggleMute() {
    const next = !muted;
    localStreamRef.current?.getAudioTracks().forEach((t) => (t.enabled = !next));
    setMuted(next);
  }

  // Camera on/off mid-call. Adding or removing a track makes the connection ask for a new offer
  // (`negotiationneeded`), which the perfect negotiation code above sends.
  async function toggleCamera() {
    const stream = localStreamRef.current;
    if (!stream) return;
    const pc = pcRef.current;
    const current = stream.getVideoTracks()[0];
    if (current) {
      current.stop();
      stream.removeTrack(current);
      const sender = pc?.getSenders().find((s) => s.track === current);
      if (pc && sender) pc.removeTrack(sender);
      setCameraOn(false);
    } else {
      try {
        const cam = await navigator.mediaDevices.getUserMedia({ video: true });
        const track = cam.getVideoTracks()[0];
        stream.addTrack(track);
        if (pc && negotiateRef.current) pc.addTrack(track, stream);
        setCameraOn(true);
      } catch {
        setError("Your camera isn't available.");
      }
    }
    showLocalPreview();
  }

  function hangUp() {
    finish(state.phase === "outgoing" ? "cancelled" : "hung_up", true);
  }

  // ---------- Lifecycle ----------
  // Open as a modal dialog (focus stays inside; the browser adds the dimmed backdrop). The `open` check
  // keeps React's development double-run of effects from opening it twice.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  // Tick the "Connected 2:13" clock once a second while the call is live.
  useEffect(() => {
    if (state.phase !== "live") return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [state.phase]);

  // Leaving the page mid-call still ends the call for both sides. The hang-up waits one tick: in
  // development React runs every effect's cleanup once right after mounting (Strict Mode) and then mounts
  // again; the re-mount cancels the pending hang-up, so only a REAL unmount ends the call.
  const finishRef = useRef(finish);
  const unmountTimer = useRef<number | null>(null);
  useEffect(() => {
    finishRef.current = finish;
  }, [finish]);
  useEffect(() => {
    if (unmountTimer.current !== null) window.clearTimeout(unmountTimer.current);
    unmountTimer.current = null;
    return () => {
      unmountTimer.current = window.setTimeout(() => finishRef.current("hung_up", true), 0);
    };
  }, []);

  const inCall = state.phase === "outgoing" || state.phase === "incoming" || state.phase === "connecting" || state.phase === "live";
  const choosing = props.mode === "outgoing" && state.phase === "idle";
  const status = choosing ? "" : callStatusWords(state, name, now);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      // Escape must not silently drop a call: during a call only "Hang up" ends it.
      onCancel={(e) => {
        if (inCall) e.preventDefault();
      }}
      onClose={onClose}
      // No `display` utility here: a closed <dialog> must stay hidden.
      className="m-auto w-[calc(100%-2rem)] max-w-2xl border-2 border-line bg-page p-0 text-left text-fg backdrop:bg-black/60"
    >
      {/* Roomy on purpose (owner, Dec 22 2026): generous padding and gaps so the call controls breathe. */}
      <div className="space-y-6 p-6 sm:p-10">
        <h2 id={titleId} className="m-0 text-2xl">
          {choosing ? `Call ${name}` : `Call with ${name}`}
        </h2>

        {/* The status is words (never colour alone), announced as it changes. */}
        <p role="status" aria-live="polite" className="m-0 min-h-7 text-lg">
          {status}
        </p>

        {error && (
          <p role="alert" className="alert m-0">
            {error}
          </p>
        )}

        {/* Video tiles: the other person (large) and our own preview (small, mirrored like a mirror).
            Always in the page so the media elements exist when the streams arrive; hidden when there is no video.
            The remote video is muted because its sound plays through the <audio> element below. */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3" hidden={!remoteVideo && !cameraOn}>
          <video
            ref={remoteVideoRef}
            autoPlay
            playsInline
            muted
            hidden={!remoteVideo}
            aria-label={`${name}'s camera`}
            className="aspect-video w-full border-2 border-line bg-black sm:col-span-2"
          />
          <video
            ref={localVideoRef}
            autoPlay
            playsInline
            muted
            hidden={!cameraOn}
            aria-label="Your camera"
            className="aspect-video w-full -scale-x-100 border-2 border-line bg-black"
          />
        </div>
        {/* The other person's voice. */}
        <audio ref={remoteAudioRef} autoPlay />

        {choosing ? (
          <>
            <p className="m-0 leading-relaxed text-fg-soft">
              Your browser will ask to use your microphone (and camera for a video call). You can switch your camera on or
              off during the call.
            </p>
            <div className="flex flex-wrap gap-4 pt-2">
              <button type="button" className="btn" disabled={starting} onClick={() => void startOutgoing(false)}>
                {starting ? "Starting…" : "Audio call"}
              </button>
              <button type="button" className="btn btn-secondary" disabled={starting} onClick={() => void startOutgoing(true)}>
                Video call
              </button>
              <button type="button" className="btn btn-quiet" onClick={() => dialogRef.current?.close()}>
                Cancel
              </button>
            </div>
            <p className="m-0 pt-2 text-sm text-fg-soft">Test feature: calls connect on the same computer or local network only.</p>
          </>
        ) : inCall ? (
          <div className="flex flex-wrap gap-4 pt-2">
            {/* The words say the current state; aria-pressed tells screen readers it is a toggle. */}
            <button type="button" className="btn btn-secondary" aria-pressed={muted} onClick={toggleMute} disabled={state.phase === "incoming"}>
              {muted ? "Muted: unmute" : "Mute"}
            </button>
            <button type="button" className="btn btn-secondary" aria-pressed={cameraOn} onClick={() => void toggleCamera()} disabled={state.phase === "incoming"}>
              {cameraOn ? "Camera off" : "Camera on"}
            </button>
            <button type="button" className="btn-danger" onClick={hangUp}>
              {state.phase === "outgoing" ? "Cancel call" : "Hang up"}
            </button>
          </div>
        ) : (
          <button type="button" className="btn" onClick={() => dialogRef.current?.close()}>
            Close
          </button>
        )}
      </div>
    </dialog>
  );
}
