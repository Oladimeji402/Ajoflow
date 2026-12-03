import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#0F1B2D",
        }}
      >
        {/* The naira sign drawn as a shape. The text glyph is not in next/og's built-in font, and fetching one at build fails. */}
        <svg width="104" height="104" viewBox="0 0 24 24" fill="none" stroke="#F59F0C" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 20V4l12 16V4" />
          <path d="M3 10h18M3 14h18" />
        </svg>
      </div>
    ),
    { ...size },
  );
}
