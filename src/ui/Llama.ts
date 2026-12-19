/**
 * The LlamaBot mark. Original vector art with the stocky ears, box muzzle and
 * sideways looks from the owner's references. No user content enters the SVG.
 */
import sharp from "sharp";

export const illustrations = {
    hello: "The llama tilting its head with a toothy grin",
    curious: "The llama giving a sideways glance, one eyebrow raised",
    draft: "The llama with a page and a pencil",
    review: "The llama inspecting a draft with a magnifying glass",
    board: "The llama checking a clipboard through square glasses",
    assignment: "The llama holding up an editor badge",
    files: "The llama holding a folder of schematics",
    feedback: "The llama listening beside a speech bubble",
    settings: "The llama carrying a steel wrench",
    brief: "The llama reading the morning brief over a mug",
    ready: "The llama waving a green flag",
    collect: "The llama holding an archive box",
    testing: "The llama wearing lab goggles",
    done: "The llama holding a gold star",
    rest: "The llama dozing on its hooves",
    working: "The llama watching an hourglass",
    hold: "The llama holding an amber sign with two pause bars",
    locked: "The llama holding a closed brass padlock",
    guide: "The llama consulting an open book",
    rejected: "A sad llama in a black suit and tie, tears running down both cheeks",
    retracted: "A solemn llama in a black suit and tie",
} as const;
export type Pose = keyof typeof illustrations;

export function llamaFilename(pose: Pose) {
    return `llamabot-${pose}.png`;
}

const ink = "#302935", wool = "#fff2d6", shade = "#e5bd91", white = "#fffdf4";
const sea = "#28c4b8", deep = "#137783", gold = "#ffc656", ochre = "#d58038";
const path = (d: string, color: string, width = 5) => `<path d="${d}" fill="${color}" stroke-width="${width}"/>`;
const fill = (d: string, color: string) => path(d,color,0);
const line = (d: string, w = 4) => path(d,"none",w);
const box = (x: number, y: number, w: number, h: number, color: string, width = 0, r = 0) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${color}" stroke-width="${width}"/>`;
const group = (transform: string, contents: string) => `<g transform="${transform}">${contents}</g>`;

const neck =
    path("M65 123H168L176 209L167 218H64L56 210Z",wool) +
    fill("M146 157H168L173 207L164 215H135Z",shade) +
    path("M159 166L193 161L201 174L179 183L187 200L164 197L155 182Z",deep) +
    path("M56 153L174 150L178 179L117 222L52 183Z",deep) +
    path("M55 150L115 168L172 148L177 168L117 207L54 175Z",sea) +
    fill("M61 166L119 180L169 161L147 178L118 188Z",deep) +
    path("M115 175L129 188L116 201L102 188Z",gold,4) +
    fill("M109 189L116 197L123 189Z",ochre);

function ear(x: number) {
    return group(`translate(${x} 0)`,path("M0 66V20L6 14H33L39 20V66Z",wool) +
        fill("M27 17H32L36 21V60H27Z",shade) + box(9,26,17,32,"#bc8a70",0,3) +
        box(10,34,13,20,"#e8ae8a") + box(6,18,20,5,white));
}

const head =
    ear(53) + ear(144) +
    path("M39 67L49 52H82V46H103V40H134V47H157V52H183L198 65V150L185 164H52L39 152Z",wool,6) +
    fill("M44 68L51 56H86V50H108V44H130V51H150V56H179L171 66H127L121 74H95V68Z",white) +
    fill("M171 68L184 56L194 66V149L183 160H159L171 147Z",shade) +
    fill("M43 141H64V149H152L162 160H54L43 150Z","#f0cda5") +
    fill("M66 84H84V78H133V84H156V129H143L138 159H77V130H66Z","#f4d6b2") +
    line("M174 78V96 M174 130V146",3) + line("M85 56V65H103V59",3.5);

function eye(x: number, y: number, dx: number, narrow: boolean) {
    const h = narrow ? 15 : 25;
    return box(x,y,32,h,white,3.4,4) +
        box(x+dx,y+1,16,h-2,"#28506a",0,2) + box(x+dx+1,y+2,12,h-5,ink,0,1.5) +
        box(x+dx+10,y+2,5,5,white,0,1) + line(`M${x-1} ${y}h34`,4.5);
}

function eyes(pose: Pose) {
    if (pose === "feedback") return eye(56,96,14,false) + eye(124,94,14,false) + line("M55 82H82 M128 76L155 81",6);
    if (pose === "brief") return eye(56,99,4,true) + eye(124,99,4,true) + line("M57 85H83 M125 88L151 81",5);
    if (pose === "ready") return line("M57 108L63 99H82L88 108 M123 108L129 99H148L154 108",6);
    if (pose === "settings") return eye(56,96,13,false) + line("M124 105H155 M54 85L83 81 M129 83L152 88",6);
    if (pose === "rest") return line("M56 107L64 113H81L89 107 M124 107L132 113H149L157 107",5);
    if (pose === "hold") return eye(56,98,13,true) + eye(124,98,13,true) + line("M55 86H83 M126 82H155",6);
    if (pose === "locked") return eye(56,96,9,true) + eye(124,96,9,true) + line("M55 80L81 85 M129 85L154 80",6);
    if (pose === "curious") {
        return eye(56,100,4,true) + eye(124,98,3,true) +
            line("M54 92L84 86 M125 82L153 84",7);
    }
    const grinning = pose === "hello" || pose === "done";
    const look = pose === "working" || pose === "review" ? 13 : pose === "guide" ? 8 : 6;
    return eye(56,94,look,false) + eye(124,grinning ? 90 : 94,grinning ? 9 : look,false) +
        line(grinning ? "M55 82L79 78 M128 74L152 79" : "M59 83H82 M130 83H153",6);
}

function muzzle(pose: Pose) {
    const grin = pose === "hello" || pose === "done";
    const mouth = grin
        ? fill("M78 136Q106 143 132 135 Q132 156 111 160H101Q83 158 78 136Z", ink) +
            fill("M87 150 Q99 145 110 155L103 158Q93 158 87 150Z","#d47570") +
            box(103,151,17,7,white,0,1.5) + line("M111 152V158",2)
        : pose === "curious" ? line("M85 148H111L123 143",4.5)
        : pose === "hold" || pose === "locked" ? line("M90 147H120",4.5)
        : pose === "rejected" ? line("M88 154Q105 140 123 154",5)
        : pose === "retracted" ? line("M89 152Q105 146 121 152",4)
        : pose === "rest" ? line("M94 147H115",4)
        : line("M88 142Q105 154 122 142",4.5);
    return path("M64 126L76 114H137L149 126V157L138 169H75L64 158Z",shade,5) +
        fill("M67 127L78 117H129L137 124V157L129 166H76L67 157Z","#f8dfb9") +
        fill("M67 138Q103 144 137 137V157L129 166H76L67 157Z","#fff1d6") +
        fill("M76 119L82 114H128L132 119L103 121Z","#ffeccc") +
        fill("M85 124Q85 118 91 120L98 123Q104 126 109 123L116 120Q123 118 123 124L110 133Q104 137 98 133Z",ink) +
        mouth;
}

const suit =
    path("M72 146H162L196 177L205 214L194 223H42L31 214L40 177Z","#161720",6) +
    path("M78 154H155L117 220Z",white,4) +
    path("M102 167H130L122 182L131 204L117 221L100 202L110 182Z","#1d1e29",3) +
    path("M74 147L117 222L56 191L72 183L49 176Z","#323341",4) +
    path("M159 147L117 222L179 191L163 183L186 176Z","#323341",4) +
    line("M155 203H175",3) + box(154,198,21,4,white);

function sorrow() {
    const tear = path("M0 0H14V28L17 34L13 40H2L-2 34L0 28Z","#64ccf5",3.5) +
        box(3,5,4,22,"#d1f8ff") + box(3,31,5,5,white,0,1);
    return line("M53 89L78 77 M133 77L159 89",7) +
        eye(54,95,12,false) + eye(126,95,5,false) +
        box(56,113,28,5,"#7dd8ff",0,1) + box(128,113,28,5,"#7dd8ff",0,1) +
        group("translate(53 117) rotate(4)",tear) + group("translate(146 117) rotate(-3)",tear);
}

function solemn() {
    return line("M55 86L79 80 M134 80L157 86",6) +
        eye(55,98,12,true) + eye(125,98,5,true);
}

const hoof = (x: number, y: number, angle = 0) =>
    group(`translate(${x} ${y}) rotate(${angle})`, box(-14,-15,28,28,wool,4.5,4) +
        box(-14,-2,28,15,"#795c52",4,3) + line("M0 6V11",3));

function props(pose: Pose) {
    switch (pose) {
        case "board":
            return box(46,87,50,37,"none",5,5) + box(116,87,50,37,"none",5,5) + line("M96 99H116",5) +
                group("translate(175 172) rotate(8)", box(-36,-41,73,87,deep,5,6) + box(-28,-32,57,70,white,3,2) +
                    box(-15,-47,31,17,gold,4,4) + path("M-20 -13L-15 -7L-6 -18 M-20 6L-15 12L-6 1","none",4) +
                    fill("M1 -15H20V-9H1Z M1 5H20V11H1Z M-18 24H20V29H-18Z",deep)) + hoof(142,189,10);
        case "assignment":
            return line("M61 165L99 193 M167 166L137 193",8) +
                box(64,164,103,59,"#70bbe9",5,6) + box(70,170,91,46,white,0,2) + box(100,156,30,16,deep,4,3) +
                box(82,178,17,16,deep,0,4) + fill("M75 210V202L82 196H99L106 202V210Z",deep) +
                box(115,182,35,6,ink) + box(115,195,26,6,"#73809a") + hoof(60,185,-12) + hoof(171,185,12);
        case "files":
            return group("translate(0 15) scale(1 .96)", path("M43 205V142H91L103 153H180V205Z",ochre) +
                group("rotate(-8 113 181)",box(66,146,88,61,white,4,2) + fill("M78 155H139V161H78Z",deep)) +
                path("M43 219L36 170H104L116 161H196L186 219Z",gold,5) +
                fill("M45 195L49 214H181L186 188L174 205H54Z","#ec9c3e") +
                box(99,180,40,16,wool,3,2) + hoof(39,188,-9) + hoof(191,188,9));
        case "feedback":
            return group("translate(0 -7)", path("M144 77V33L154 23H213L225 34V77L215 87H177L158 102V87H154Z","#a2e8ea",5) +
                fill("M149 64V74L157 82H164V91L175 82H212L220 75V65L210 74H157Z","#4cb5c1") +
                box(159,49,10,10,ink,0,2) + box(180,49,10,10,ink,0,2) + box(201,49,10,10,ink,0,2)) + hoof(64,165,-14);
        case "settings":
            return group("rotate(29 180 159)",
                path("M168 218V160L150 145V115L163 101H169V130L182 137L195 130V101H201L214 115V145L196 160V218L188 226H176Z","#a5bad2",6) +
                fill("M156 118L163 111V134L181 145V150L156 139Z","#e9f6ff") +
                box(178,162,8,39,"#54728e",0,3) + box(176,208,12,10,ink,0,3)) + hoof(166,188,27);
        case "brief":
            return path("M96 171H133L143 180V195L132 205H103V194H127V182H96Z",white,4) +
                path("M31 163H113V201L101 216H43L31 202Z","#e17650",5) + box(29,157,86,14,wool,4,4) +
                fill("M42 174H49V201H42Z",wool) + fill("M68 179H80V185H86V197H80V203H68V197H62V185H68Z",white) +
                hoof(35,188,9) + hoof(137,192,8);
        case "ready":
            return line("M173 203V56",9) + box(165,48,16,16,gold,4,4) +
                path("M175 64H223L212 87L223 110H175Z","#4ad193",5) +
                line("M183 86L191 94L205 78",5) + hoof(172,176,-10);
        case "hold":
            return path("M153 136H206L216 146V200L206 210H153L143 200V146Z",gold,6) +
                fill("M147 192L157 202H203L212 194V199L204 206H155L147 198Z",ochre) +
                fill("M149 148L156 141H202L206 145H158L149 154Z","#ffe7a0") +
                box(163,153,12,39,ink,0,1) + box(184,153,12,39,ink,0,1) + hoof(144,198,-14);
        case "locked":
            return path("M153 168V141L164 129H191L202 141V168H189V147L184 142H171L166 147V168Z",white,5) +
                box(142,159,71,54,gold,6,6) + box(147,201,61,8,ochre,0,2) +
                fill("M169 174L174 169H182L187 174V182L182 186L185 198H171L174 186L169 182Z",ink) + hoof(142,196,-12);
        case "review":
            return line("M165 127L203 190",16) + line("M180 151L201 184",8) +
                path("M152 140A38 38 0 1 0 151.9 140Z",gold,5) +
                path("M152 132A30 30 0 1 0 151.9 132Z","#c0ece7",4) +
                eye(135,89,10,false) + line("M128 92L141 80",4) + hoof(193,179,-27);
        case "collect":
            return box(48,169,142,53,ochre,5,4) + box(45,162,148,19,gold,5,4) +
                box(102,174,34,27,wool,4,3) + box(115,183,8,11,ink) + hoof(49,189,-14) + hoof(191,189,14);
        case "guide":
            return path("M40 159L116 180L194 159V208L116 229L40 208Z",deep) +
                path("M50 150L88 155L116 170L144 155L181 150V200L143 206L116 218L88 206L50 200Z",white,4) +
                line("M116 170V217 M67 170L96 178 M67 183L89 189 M135 178L165 169 M135 190L158 184",3.3) +
                hoof(45,188,-12) + hoof(185,188,12);
        case "draft":
            return group("translate(62 167) rotate(-10)",box(-27,-19,66,69,white,4.5,3) +
                line("M-14 -4 H24 M-14 10 H25 M-14 24 H12",3.4)) +
                group("translate(162 176) rotate(40)",path("M-10 -40V17L0 38L10 17V-40Z",gold) +
                    box(-10,-55,20,16,"#f0856b",4,3) + path("M-10 17H10L0 38Z",wool,3) + line("M0 29V34",4)) +
                hoof(44,194,17) + hoof(177,179,21);
        case "testing":
            return box(36,90,161,21,deep,4,2) + box(44,83,56,42,sea,4,7) + box(111,83,57,42,sea,4,7) +
                box(51,90,42,28,"#a7eaea",3,4) + box(118,90,43,28,"#a7eaea",3,4) +
                eye(56,92,8,false) + eye(124,92,8,false) + line("M101 94H110",6);
        case "done":
            return group("translate(181 172) rotate(10)", path("M0 -43L14 -16L45 -12L22 10L28 40L0 26L-28 40L-22 10L-45 -12L-14 -16Z",gold)
                + fill("M-20 29L0 11L20 29L0 22Z",ochre) + line("M-20 -5L-9 -7L-4 -17",3.5)) + hoof(160,199,-19);
        case "rest": return hoof(78,203,8) + hoof(151,203,-8);
        case "working":
            return group("translate(181 173) rotate(10)",
                path("M-23 -30V-15L-6 1L-23 16V32H23V16L6 1L23 -15V-30Z","#c6efeb") +
                fill("M-18 28L0 13L18 28Z M-15 -18H15L0 -4Z",ochre) +
                box(-28,-40,56,12,gold,4,2) + box(-28,31,56,12,gold,4,2)) + hoof(155,189,16);
        default: return "";
    }
}

export function llamaSvg(pose: Pose): string {
    const mourning = pose === "retracted" || pose === "rejected";
    const face = head + (mourning ? "" : eyes(pose)) + muzzle(pose) +
        (pose === "rejected" ? sorrow() : pose === "retracted" ? solemn() : "");
    const tilt = pose === "hello" ? 11 : pose === "curious" ? -4 : pose === "rest" ? -6 :
        pose === "feedback" ? -8 : pose === "brief" ? 5 : 0;
    return `<svg width="240" height="240" viewBox="0 0 240 240" xmlns="http://www.w3.org/2000/svg">
        <defs><filter id="edge" x="-20%" y="-20%" width="140%" height="140%" color-interpolation-filters="sRGB">
            <feMorphology in="SourceAlpha" operator="dilate" radius="3" result="shape"/>
            <feFlood flood-color="#fff4dc" result="ivory"/>
            <feComposite in="ivory" in2="shape" operator="in" result="border"/>
            <feMerge><feMergeNode in="border"/><feMergeNode in="SourceGraphic"/></feMerge>
        </filter></defs>
        <g filter="url(#edge)" stroke="${ink}" stroke-linecap="round" stroke-linejoin="round">
            ${mourning ? suit : neck}${group(`translate(${pose === "ready" || pose === "settings" ? -23 : pose === "feedback" ? -14 : 0} ${pose === "hello" ? 7 : pose === "rest" ? 14 : pose === "feedback" ? 8 : 0}) rotate(${tilt} 115 140)`,face)}${props(pose)}
        </g>
    </svg>`;
}

const cache = new Map<Pose, Promise<Buffer>>();
export function llamaIcon(pose: Pose): Promise<Buffer> {
    let pending = cache.get(pose);
    if (!pending) {
        pending = sharp(Buffer.from(llamaSvg(pose)), { density: 144 }).resize(192).png({ palette: true, colours: 96 }).toBuffer();
        cache.set(pose, pending);
        void pending.catch(() => cache.delete(pose));
    }
    return pending;
}
