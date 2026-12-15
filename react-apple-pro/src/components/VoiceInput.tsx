import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Mic, Square } from "lucide-react";
import { gateway } from "../core/gateway";
import { useApp } from "../core/state";
import { string } from "../core/types";

/** Voice is an editable input draft. Transcription never submits a chat turn. */
export function VoiceInput({
  enabled,
  disabled,
  maxDuration = 60,
  maxMegabytes = 20,
  onTranscript,
}: {
  enabled: boolean;
  disabled: boolean;
  maxDuration?: number;
  maxMegabytes?: number;
  onTranscript(text: string): void;
}) {
  const [status, setStatus] = useState<
    "idle" | "starting" | "recording" | "transcribing"
  >("idle");
  const recording = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const mounted = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelRequest = useRef<(() => void) | undefined>(undefined);
  const transcript = useRef(onTranscript);
  transcript.current = onTranscript;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
      cancelRequest.current?.();
      if (recording.current?.state === "recording") recording.current.stop();
      stream.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);
  const start = async () => {
    if (!enabled) {
      useApp.getState().setView("settings");
      return;
    }
    if (status === "recording") {
      recording.current?.stop();
      return;
    }
    if (status !== "idle") return;
    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      useApp
        .getState()
        .showNotice("当前浏览器不支持录音，请使用最新版浏览器。");
      return;
    }
    setStatus("starting");
    try {
      const audio = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current) {
        audio.getTracks().forEach((track) => track.stop());
        return;
      }
      stream.current = audio;
      const mimeType = [
        "audio/webm;codecs=opus",
        "audio/mp4",
        "audio/ogg;codecs=opus",
      ].find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(
        audio,
        mimeType ? { mimeType } : undefined,
      );
      recording.current = recorder;
      const chunks: BlobPart[] = [];
      const startedAt = Date.now();
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onstop = () => {
        clearTimeout(timer.current);
        audio.getTracks().forEach((track) => track.stop());
        if (!mounted.current) return;
        const duration = Date.now() - startedAt;
        const blob = new Blob(chunks, { type: recorder.mimeType });
        if (duration < 600 || !blob.size) {
          setStatus("idle");
          useApp.getState().showNotice("录音较短，请再说一句完整的话。");
          return;
        }
        if (blob.size > maxMegabytes * 1024 ** 2) {
          setStatus("idle");
          useApp.getState().showNotice("录音超出当前转写服务的大小限制。");
          return;
        }
        setStatus("transcribing");
        const reader = new FileReader();
        reader.onload = () => {
          if (!mounted.current) return;
          const requestId = `voice-${crypto.randomUUID()}`;
          const done = () => {
            clearTimeout(timer.current);
            off();
            cancelRequest.current = undefined;
            if (mounted.current) setStatus("idle");
          };
          const off = gateway.onEvent((event) => {
            if (event.request_id !== requestId) return;
            if (event.event === "transcription_result") {
              done();
              if (mounted.current && string(event.text).trim())
                transcript.current(string(event.text));
            }
            if (event.event === "transcription_error") {
              done();
              if (mounted.current)
                useApp
                  .getState()
                  .showNotice(string(event.detail, "语音转写失败，请重试。"));
            }
          });
          cancelRequest.current = done;
          timer.current = setTimeout(() => {
            done();
            if (mounted.current)
              useApp.getState().showNotice("语音转写等待超时，请检查服务。");
          }, 90000);
          try {
            gateway.send({
              type: "transcribe_audio",
              request_id: requestId,
              data_url: reader.result,
              duration_ms: duration,
            });
          } catch (error) {
            done();
            useApp.getState().showNotice(String(error));
          }
        };
        reader.onerror = () => {
          if (mounted.current) {
            setStatus("idle");
            useApp.getState().showNotice("无法读取录音，请重试。");
          }
        };
        reader.readAsDataURL(blob);
      };
      recorder.start();
      setStatus("recording");
      timer.current = setTimeout(
        () => recorder.state === "recording" && recorder.stop(),
        Math.max(1, maxDuration) * 1000,
      );
    } catch (error) {
      stream.current?.getTracks().forEach((track) => track.stop());
      if (mounted.current) {
        setStatus("idle");
        useApp
          .getState()
          .showNotice(
            error instanceof DOMException && error.name === "NotAllowedError"
              ? "未获得麦克风权限，可在浏览器中开启。"
              : "暂时无法录音，请检查麦克风。",
          );
      }
    }
  };
  const label =
    status === "recording"
      ? "结束录音并转写"
      : status === "transcribing"
        ? "正在转写"
        : enabled
          ? "语音输入"
          : "在设置中开启语音转写";
  return (
    <button
      className={`icon-button voice-input ${status === "recording" ? "is-recording" : ""}`}
      aria-label={label}
      title={label}
      disabled={disabled || status === "starting" || status === "transcribing"}
      onClick={() => void start()}
    >
      {status === "recording" ? (
        <Square size={15} fill="currentColor" />
      ) : status === "starting" || status === "transcribing" ? (
        <LoaderCircle size={18} className="spin" />
      ) : (
        <Mic size={18} />
      )}
    </button>
  );
}
