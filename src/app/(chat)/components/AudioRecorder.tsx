"use client";

import { Loader2, Mic, Square } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { reportClientError } from "@/lib/client-error-reporting";
import type { AttachmentData } from "@/types/chat";
import { CHAT_REACTIVITY_COPY } from "../chat/chat-reactivity-ui";
import {
  chooseRecordingPlan,
  encodeSpeechWav,
  recordingFileName,
  SPEECH_BITS_PER_SECOND,
} from "./audio-recording";

const MAX_RECORDING_MS = 120_000;

/**
 * Some Chromium builds report MP4/AAC as supported and then record nothing.
 * After one empty MP4 recording this page records Opus and uploads WAV.
 */
let mp4RecordingFailed = false;

interface AudioRecorderProps {
  onRecordingComplete: (attachment: AttachmentData) => void;
  onRecordingStateChange?: (isBusy: boolean) => void;
  disabled?: boolean;
}

type RecordingState =
  | "idle"
  | "requesting"
  | "recording"
  | "converting"
  | "uploading"
  | "ready"
  | "error";

export function AudioRecorder({
  onRecordingComplete,
  onRecordingStateChange,
  disabled,
}: AudioRecorderProps) {
  const [recordingState, setRecordingState] = useState<RecordingState>("idle");
  const [recordingDuration, setRecordingDuration] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const autoStopRef = useRef<NodeJS.Timeout | null>(null);

  // Cleanup function
  const cleanup = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    // A stale timer would otherwise stop the next recording early.
    if (autoStopRef.current) {
      clearTimeout(autoStopRef.current);
      autoStopRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        track.stop();
      });
      streamRef.current = null;
    }
    mediaRecorderRef.current = null;
    chunksRef.current = [];
    setRecordingDuration(0);
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      cleanup();
    };
  }, [cleanup]);

  const startRecording = async () => {
    try {
      setRecordingState("requesting");

      // Request microphone access
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          sampleRate: 44100,
          channelCount: 1,
        },
      });
      streamRef.current = stream;

      const plan = chooseRecordingPlan(
        (type) =>
          MediaRecorder.isTypeSupported(type) &&
          !(mp4RecordingFailed && type.startsWith("audio/mp4")),
      );
      const mediaRecorder = new MediaRecorder(stream, {
        ...(plan.recorderMimeType ? { mimeType: plan.recorderMimeType } : {}),
        audioBitsPerSecond: SPEECH_BITS_PER_SECOND,
      });
      mediaRecorderRef.current = mediaRecorder;
      chunksRef.current = [];

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onstop = async () => {
        try {
          const recording = new Blob(chunksRef.current, {
            type: mediaRecorder.mimeType || plan.recorderMimeType,
          });
          if (recording.size === 0) {
            if (plan.upload === "as-recorded") mp4RecordingFailed = true;
            throw new Error("Empty recording");
          }

          // MP4/AAC is uploaded as recorded; Opus becomes a 16 kHz mono WAV
          // because older iPhones cannot play it.
          let file = recording;
          if (plan.upload === "speech-wav") {
            setRecordingState("converting");
            file = await encodeSpeechWav(recording);
          }

          const formData = new FormData();
          formData.append(
            "file",
            new Blob([file], { type: plan.contentType }),
            recordingFileName(plan),
          );

          setRecordingState("uploading");
          const response = await fetch("/api/upload", {
            method: "POST",
            body: formData,
          });

          if (!response.ok) {
            if (response.status === 402) {
              setRecordingState("error");
              toast.error(CHAT_REACTIVITY_COPY.audioPaidAccessRequired, {
                action: {
                  label: CHAT_REACTIVITY_COPY.viewPlans,
                  onClick: () => window.location.assign("/pricing"),
                },
              });
              return;
            }
            throw new Error("Upload failed");
          }

          const data = await response.json();

          // The chat request carries only this stored reference.
          onRecordingComplete({
            id: data.id,
            name: data.name,
            contentType: plan.contentType,
            size: data.size,
            url: data.url,
          });

          setRecordingState("ready");
          toast.success(CHAT_REACTIVITY_COPY.audioReady);
        } catch (error) {
          reportClientError(error, { source: "chat.audio.process_recording" });
          setRecordingState("error");
          toast.error(CHAT_REACTIVITY_COPY.audioFailed);
        } finally {
          cleanup();
          window.setTimeout(() => setRecordingState("idle"), 700);
        }
      };

      mediaRecorder.onerror = (event) => {
        reportClientError(event, { source: "chat.audio.media_recorder" });
        toast.error("Errore durante la registrazione");
        cleanup();
        setRecordingState("error");
        window.setTimeout(() => setRecordingState("idle"), 700);
      };

      // Start recording
      // One-second chunks: 100 ms MP4 fragments add about 15% overhead.
      mediaRecorder.start(1000);
      setRecordingState("recording");

      // Start duration timer
      timerRef.current = setInterval(() => {
        setRecordingDuration((prev) => prev + 1);
      }, 1000);

      // Auto-stop after 2 minutes (max reasonable voice message)
      autoStopRef.current = setTimeout(() => {
        if (mediaRecorderRef.current?.state === "recording") {
          stopRecording();
          toast.info(CHAT_REACTIVITY_COPY.audioAutoStopped);
        }
      }, MAX_RECORDING_MS);
    } catch (error) {
      reportClientError(error, { source: "chat.audio.start_recording" });
      if ((error as Error).name === "NotAllowedError") {
        toast.error(
          "Accesso al microfono negato. Controlla i permessi del browser.",
        );
      } else if ((error as Error).name === "NotFoundError") {
        toast.error("Nessun microfono trovato.");
      } else {
        toast.error("Impossibile avviare la registrazione");
      }
      cleanup();
      setRecordingState("idle");
    }
  };

  const stopRecording = () => {
    if (
      mediaRecorderRef.current &&
      mediaRecorderRef.current.state === "recording"
    ) {
      mediaRecorderRef.current.stop();
    }
  };

  const handleClick = () => {
    if (recordingState === "idle") {
      startRecording();
    } else if (recordingState === "recording") {
      stopRecording();
    }
  };

  // Format duration as MM:SS
  const formatDuration = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, "0")}:${secs
      .toString()
      .padStart(2, "0")}`;
  };

  const isRecording = recordingState === "recording";
  const isProcessing =
    recordingState === "converting" ||
    recordingState === "uploading" ||
    recordingState === "requesting";
  const isBusy = isRecording || isProcessing;
  const durationLabel = formatDuration(recordingDuration);
  const buttonLabel = isRecording
    ? "Ferma registrazione"
    : "Registra messaggio vocale";

  useEffect(() => {
    onRecordingStateChange?.(isBusy);

    return () => {
      onRecordingStateChange?.(false);
    };
  }, [isBusy, onRecordingStateChange]);

  return (
    <div className="relative flex min-w-0 items-center gap-2">
      {isRecording && (
        <time
          className="px-1 text-xs font-mono tabular-nums text-red-600 dark:text-red-300"
          dateTime={`PT${recordingDuration}S`}
          aria-live="polite"
        >
          {durationLabel}
        </time>
      )}

      <Button
        type="button"
        size="icon"
        variant={isRecording ? "destructive" : "ghost"}
        className={`h-10 w-10 rounded-full transition-[background-color,color,box-shadow,opacity,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-[background-color,color,box-shadow,opacity] ${
          isRecording
            ? "bg-red-500 hover:bg-red-600 animate-pulse"
            : "hover:bg-muted"
        }`}
        onClick={handleClick}
        disabled={disabled || isProcessing}
        title={buttonLabel}
        aria-label={buttonLabel}
      >
        {isProcessing ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : isRecording ? (
          <Square className="h-4 w-4 fill-current" />
        ) : (
          <Mic className="h-4 w-4" />
        )}
      </Button>
    </div>
  );
}
