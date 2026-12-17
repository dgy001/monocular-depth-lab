import { useCallback, useEffect, useRef, useState } from "react";

export function useCamera() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const syntheticCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const syntheticRafRef = useRef<number | null>(null);
  const [status, setStatus] = useState("idle");
  const [ready, setReady] = useState(false);

  const stop = useCallback(() => {
    if (syntheticRafRef.current) {
      cancelAnimationFrame(syntheticRafRef.current);
      syntheticRafRef.current = null;
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    syntheticCanvasRef.current = null;
    setReady(false);
    setStatus("stopped");
  }, []);

  const start = useCallback(async () => {
    stop();
    setStatus("requesting camera");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          facingMode: "environment",
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setReady(true);
      setStatus("camera live");
    } catch (error) {
      setReady(false);
      setStatus(error instanceof Error ? error.message : "camera unavailable");
    }
  }, [stop]);

  const startSynthetic = useCallback(async () => {
    stop();
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    syntheticCanvasRef.current = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const draw = (time: number) => {
      drawSyntheticScene(ctx, canvas.width, canvas.height, time * 0.001);
      syntheticRafRef.current = requestAnimationFrame(draw);
    };
    draw(performance.now());

    const stream = canvas.captureStream(30);
    streamRef.current = stream;
    if (videoRef.current) {
      videoRef.current.srcObject = stream;
      await videoRef.current.play();
    }
    setReady(true);
    setStatus("synthetic live");
  }, [stop]);

  useEffect(() => stop, [stop]);

  return { videoRef, syntheticCanvasRef, ready, status, start, startSynthetic, stop };
}

function drawSyntheticScene(ctx: CanvasRenderingContext2D, width: number, height: number, time: number) {
  const horizon = height * 0.43;
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, "#263234");
  gradient.addColorStop(0.46, "#151b19");
  gradient.addColorStop(1, "#090b09");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = "#273128";
  ctx.beginPath();
  ctx.moveTo(0, horizon);
  ctx.lineTo(width, horizon * 0.9);
  ctx.lineTo(width, height);
  ctx.lineTo(0, height);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = "rgba(238,244,232,0.18)";
  ctx.lineWidth = 2;
  for (let index = -7; index <= 7; index += 1) {
    const x = width * 0.5 + index * width * 0.095 + Math.sin(time * 0.8) * 18;
    ctx.beginPath();
    ctx.moveTo(width * 0.5, horizon);
    ctx.lineTo(x, height);
    ctx.stroke();
  }

  drawBox(ctx, width * (0.22 + Math.sin(time * 0.48) * 0.06), height * 0.64, width * 0.12, "#c7ee5f");
  drawBox(ctx, width * (0.75 + Math.sin(time * 0.37) * 0.04), height * 0.53, width * 0.08, "#5feec6");
  drawPerson(ctx, width * (0.52 + Math.sin(time * 0.9) * 0.18), height * 0.6, width * 0.065);
}

function drawBox(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, color: string) {
  ctx.fillStyle = color;
  ctx.fillRect(x - size / 2, y - size / 2, size, size);
  ctx.fillStyle = "rgba(0,0,0,0.28)";
  ctx.fillRect(x - size / 2, y - size / 2, size, size * 0.24);
}

function drawPerson(ctx: CanvasRenderingContext2D, x: number, y: number, size: number) {
  ctx.fillStyle = "#eef4e8";
  ctx.beginPath();
  ctx.arc(x, y - size * 0.8, size * 0.22, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = size * 0.16;
  ctx.strokeStyle = "#eef4e8";
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x, y - size * 0.55);
  ctx.lineTo(x, y + size * 0.15);
  ctx.moveTo(x, y - size * 0.22);
  ctx.lineTo(x - size * 0.38, y + size * 0.05);
  ctx.moveTo(x, y - size * 0.22);
  ctx.lineTo(x + size * 0.38, y + size * 0.05);
  ctx.moveTo(x, y + size * 0.15);
  ctx.lineTo(x - size * 0.28, y + size * 0.72);
  ctx.moveTo(x, y + size * 0.15);
  ctx.lineTo(x + size * 0.28, y + size * 0.72);
  ctx.stroke();
}
