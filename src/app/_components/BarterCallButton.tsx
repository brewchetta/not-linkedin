"use client";

// The "Call" button on a Barter / Trade match card (migration 0054, a localhost test). The page draws it
// only while an admin has switched calls ON; the database refuses calls when they are off anyway.
// Pressing it opens the call panel, which first asks "Audio call" or "Video call": nothing (not even the
// microphone) starts before that second click.
import { useState } from "react";
import BarterCallPanel from "./BarterCallPanel";

export default function BarterCallButton({ handle, name }: { handle: string; name: string }) {
  // The panel exists only while open, so a closed panel holds no microphone, connection or channel.
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn btn-secondary" onClick={() => setOpen(true)}>
        Call
      </button>
      {open && <BarterCallPanel mode="outgoing" handle={handle} name={name} onClose={() => setOpen(false)} />}
    </>
  );
}
