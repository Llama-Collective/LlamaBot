/** Shared drawing primitives for the 240px llama portraits. All coordinates are local constants. */
export const ink = "#302935", wool = "#fff2d6", shade = "#e5bd91", white = "#fffdf4";
export const sea = "#28c4b8", deep = "#137783", gold = "#ffc656", ochre = "#d58038";
export const path = (d: string, color: string, width = 5) => `<path d="${d}" fill="${color}" stroke-width="${width}"/>`;
export const fill = (d: string, color: string) => path(d,color,0);
export const line = (d: string, w = 4) => path(d,"none",w);
export const box = (x: number, y: number, w: number, h: number, color: string, width = 0, r = 0) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${color}" stroke-width="${width}"/>`;
export const group = (transform: string, contents: string) => `<g transform="${transform}">${contents}</g>`;

export function eye(x: number, y: number, dx: number, narrow: boolean) {
    const h = narrow ? 15 : 25;
    return box(x,y,32,h,white,3.4,4) +
        box(x+dx,y+1,16,h-2,"#28506a",0,2) + box(x+dx+1,y+2,12,h-5,ink,0,1.5) +
        box(x+dx+10,y+2,5,5,white,0,1) + line(`M${x-1} ${y}h34`,4.5);
}

export const hoof = (x: number, y: number, angle = 0) =>
    group(`translate(${x} ${y}) rotate(${angle})`, box(-14,-15,28,28,wool,4.5,4) +
        box(-14,-2,28,15,"#795c52",4,3) + line("M0 6V11",3));

export const circle = (cx: number, cy: number, r: number, color: string, width = 5) =>
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}" stroke-width="${width}"/>`;
export const at = (x: number, y: number, angle: number, art: string) =>
    group(`translate(${x} ${y}) rotate(${angle})`,art);
