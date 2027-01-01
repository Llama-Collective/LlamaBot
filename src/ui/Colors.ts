/** Sandstone, oxidized copper and redstone. A state is also spelled out, never encoded by color alone. */
export const color = {
    sand: 0xd4b38a,
    teal: 0x3bb1a3,
    blue: 0x779adc,
    ready: 0x60b583,
    waiting: 0xe2a95c,
    warning: 0xda695c,
    muted: 0x87939e,
} as const;
export type Tone = keyof typeof color;
