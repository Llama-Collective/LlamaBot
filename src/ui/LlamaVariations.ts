/**
 * Small, single-prop portraits. Headwear follows the head tilt. Hooves and
 * items are in the frame of the scarf, so the expression can look at them.
 */
import type { Original } from "./Llama.js";
import { at, box, circle, deep, fill, gold, group, hoof, ink, line, ochre, path, sea, shade, white, wool } from "./LlamaDrawing.js";

const coral = "#f17a58", red = "#ba4048", mint = "#54d599", sky = "#80d9ff", blue = "#3679ae",
    steel = "#a6bad0", slate = "#596481", glass = "#cefbf8", paper = "#fffdf7", wood = "#b97748";
const glasses = box(45,87,51,36,"none",5,4) + box(116,87,51,36,"none",5,4) + line("M96 99H116",5);
const goggles = box(37,90,12,20,deep,4,2) + box(163,90,34,20,deep,4,2) +
    box(44,85,55,39,"none",8,6) + box(113,85,55,39,"none",8,6) +
    `<g stroke="${sea}">` + box(44,85,55,39,"none",4,6) + box(113,85,55,39,"none",4,6) + "</g>" + line("M100 95H112",6);
const tick = line("M-18 0L-5 13L19 -13",9);
const gleam = fill("M-21 -1H-15V-10H-9V-16H1V-22H-12V-16H-18V-11H-21Z",white);
const grip = (x: number, y: number) => hoof(x,y,-12) + hoof(232-x,y,12);
const letter = box(-47,-31,94,62,paper,5,5) + line("M-45 28L-9 -3 M45 28L9 -3",4) +
    path("M-46 -28L0 6L46 -28Z",wool,4) + box(-10,-4,20,17,coral,4,4);
const note = box(-32,-41,65,82,paper,5,3) + box(-19,-25,37,7,deep) + box(-19,-9,37,6,steel) +
    box(-19,4,37,6,steel) + box(-19,17,26,6,steel);
const tag = path("M-52 -11L-31 -32H46L52 -26V25L46 31H-31L-52 10Z",gold) +
    fill("M-47 9L-29 25H46V12H-29L-47 0Z",ochre) + circle(-30,-1,7,wool,4);
const pencil = path("M-10 -44V31L0 50L10 31V-44Z",gold,4) + box(-10,-52,20,15,coral,4,2) +
    path("M-10 29H10L0 50Z",wool,3) + fill("M-5 41H5L0 50Z",ink);
const hardHat = path("M31 72V56H42V42L62 26H90V17H129V26H159L181 43V56H192V72Z",gold,5) +
    fill("M46 54V45L64 31H82L64 42V54Z",wool) + fill("M134 32H157L176 45V55H152Z",ochre) +
    box(34,61,155,8,ochre) + line("M90 24V48 M129 24V48 M41 57H183",4);
const board = box(-64,-33,128,66,wood,5,4) + box(-56,-25,112,50,"#225960",3,1);
const boardAt = (x: number, y: number, artwork: string) => at(x,y,0,board + artwork);
const resultSign = (color: string, symbol: string) => at(173,171,-5,
    box(-42,-38,84,76,deep,5,6) + box(-35,-31,70,62,color,4,4) + symbol) + hoof(134,193,12);
const flag = (color: string) => line("M176 198V57",9) + box(168,49,16,16,gold,4,3) +
    path("M178 65H224V115H178Z",color,5) + hoof(175,178,-7);

interface Variation {
    readonly description: string;
    readonly expression: Exclude<Original,"rejected" | "retracted">;
    readonly tilt: number;
    readonly prop: string;
    readonly x: number;
    readonly y: number;
    readonly wear?: string;
}
function portrait(description: string, expression: Variation["expression"], tilt: number, prop: string, x = 0, wear?: string): Variation {
    return { description: "The llama " + description, expression, tilt, prop, x, y: Math.abs(tilt), wear };
}

export const variations = {
    // Introductions and the five submission questions.
    wave: portrait("winking and waving one hoof", "settings", -9,
        group("rotate(17 181 159)", path("M163 193V119H199V174L190 193Z",wool) +
            box(162,108,38,30,"#795c52",5,4) + line("M181 110V121",4) + fill("M183 141H196V174L186 188H177Z",shade)) +
        line("M184 80L188 62 M200 87L214 74 M209 101H225",6), -6),
    wheat: portrait("grinning with a sheaf of wheat", "hello", 6,
        at(169,165,18,line("M-12 44L-22 -32 M0 44V-45 M13 44L25 -32",8) +
            [-1,0,1].map(i => at(24*i,Math.abs(i)*12,i*9,
                path("M0 5L-11 -9V-31L0 -48L11 -31V-9Z",gold,4) + line("M-10 -24L0 -15L10 -24",3))).join("") +
            box(-23,11,46,14,coral,4,2)) + hoof(151,195,13), -10),
    portrait: portrait("holding a framed portrait of the designer", "feedback", -5,
        at(175,171,8,box(-40,-45,80,90,gold,5,4) + box(-31,-35,62,70,sky,4,1) +
            path("M-26 31V15L-16 6H16L26 15V31Z",deep,4) +
            box(-15,-24,30,31,wool,4,3) + fill("M-14 -22H13V-13H-5V-8H-14Z",wood) +
            box(-10,-7,5,6,ink) + box(4,-7,5,6,ink)) + hoof(139,192,10), -9),
    quill: portrait("raising a long feather pen", "curious", 6,
        group("rotate(23 174 147)",path("M174 181L153 159V116L165 125V103L180 77L194 99V138L184 150H194L188 165Z",sky,5) +
            fill("M177 169L180 87L189 102V133L178 149V158H186Z",blue) + line("M172 208L178 111",5)) +
        hoof(155,183,21),-16),
    signpost: portrait("checking a pair of direction signs", "working", -4,
        box(174,114,16,101,wood,5,2) + path("M134 125H205L222 142L205 159H134Z",gold) +
        path("M218 163H142L125 180L142 197H218Z",sea) + line("M148 142H193 M155 180H197",5) +
        hoof(163,202,12), -14),
    compass: portrait("checking a compass", "curious", 4,
        at(169,166,-7,box(-12,-57,24,20,gold,5,5) + circle(0,0,49,slate,5) + circle(0,0,39,white,4) +
            line("M0 -35V-28 M34 0H28 M0 35V28 M-35 0H-28",4) +
            path("M-19 26L-9 -7L19 -26L9 7Z",coral,4) + path("M-19 26L-9 -7L9 7Z",deep,3) +
            circle(0,0,5,gold,3)) + hoof(132,194,12), -5),
    tags: portrait("holding a gold tag by its loop", "ready", -5,
        line("M121 172Q102 160 120 153Q140 146 147 177",5) +
        at(170,185,13,tag + line("M-1 -15L-6 11 M18 -15L13 11 M-13 -7H27 M-16 4H24",5)) +
        hoof(109,177,-23), -10),
    labels: portrait("sorting two colored labels", "brief", 5,
        at(87,182,-15,tag) + at(153,188,9,path("M-50 -27H30L53 -6V7L30 28H-50Z",sea) +
            circle(28,0,6,white,4) + line("M-36 -10H8 M-36 4H-8",5)) + grip(45,196)),
    camera: portrait("taking a picture with a square camera", "settings", 0,
        group("translate(0 17)",box(100,105,59,21,steel,5,3) + box(68,110,22,13,coral,4,2) + box(58,119,144,83,slate,6,6) +
        box(61,123,138,21,steel) + box(170,127,20,11,gold,3,2) + circle(128,159,39,steel,5) +
        circle(128,159,29,deep,5) + circle(128,159,18,ink,0) + at(128,159,0,gleam) +
        hoof(61,162,-10) + hoof(195,175,15)), 0),
    photo: portrait("displaying a snapshot of the mountains", "feedback", -6,
        at(166,172,10,box(-52,-43,104,88,paper,5,3) + box(-43,-34,86,58,sky) + box(14,-26,17,17,gold) +
            fill("M-43 12L-17 -15L12 15L28 -3L43 10V24H-43Z",deep) + fill("M-28 -3L-17 -15L-6 -3Z",white) +
            box(-43,18,86,6,mint)) + hoof(123,198,12), -6),
    blueprint: portrait("studying a blueprint of a repeater", "guide", 0,
        box(42,154,151,67,blue,5) + box(50,160,134,55,sky,0,3) +
        path("M81 202V173H151V202Z",blue,4) + line("M62 187H81 M151 187H172",4) +
        box(90,180,12,14,white) + box(127,180,12,14,white) +
        box(37,150,18,75,glass,4,4) + box(179,150,18,75,glass,4,4) + grip(40,185)),
    disk: portrait("holding a blue floppy disk", "ready", 5,
        at(170,169,8,path("M-43 -44H29L43 -30V43H-43Z",blue,5) + box(-27,-43,47,30,steel,4,1) +
            box(1,-38,10,18,slate) + box(-31,-1,62,44,paper,4,2) + box(-22,8,44,5,coral) + box(-22,21,35,5,steel)) +
        hoof(132,191,10), -9),
    download: portrait("catching a download in a tray", "working", -8,
        path("M161 100H186V139H209L173 178L137 139H161Z",mint,6) + fill("M166 107H174V140H166Z",glass) +
        path("M127 174H145V190H201V174H219V209H127Z",steel) + hoof(127,194,15),-12),
    notebook: portrait("taking notes in a spiral pad", "brief", 3,
        at(73,172,-9,box(-41,-42,82,86,coral,5,4) + note + line("M-20 -48V-35 M-2 -48V-35 M16 -48V-35",6)) +
        at(156,172,56,pencil) + hoof(39,193,10) + hoof(171,181,15), 5, glasses),

    // Reading, reviewing, assigning and answering questions.
    inspector: portrait("looking through a brass spyglass", "settings", 0,
        path("M126 93L190 74V140L126 117Z",ochre,5) + box(116,89,18,34,gold,5,3) +
        path("M149 87L162 83V129L149 125Z",gold,4) + circle(190,106,35,gold,6) + circle(190,106,26,deep,4) +
        at(190,106,0,gleam) + hoof(168,145,17), -6),
    proofreader: portrait("checking a page with a red pencil", "curious", -4,
        at(170,173,12, note + line("M-20 14L-12 22L4 4",6)) +
        at(50,167,-32, path("M-9 43V-29L0 -48L9 -29V43Z",coral,5) + path("M-9 -28L0 -48L9 -28Z",wool,4) +
            box(-9,24,18,12,steel,3)) + hoof(65,189,-19) + hoof(191,199,11), -5, glasses),
    monocle: portrait("peering over a brass monocle", "hold", 6,
        line("M55 116Q26 163 64 188",4) + hoof(54,177,-14), 6,
        circle(72,105,27,gold,4) + circle(72,105,19,glass,3) + box(64,95,17,20,ink,0,2) +
            box(73,95,6,6,white,0,1) + line("M52 86L61 80",4)),
    pins: portrait("pinning colored slips on the review board", "guide", -3,
        boardAt(117,186,box(-46,-15,23,31,gold) + box(-11,-15,23,31,paper) + box(24,-15,23,31,mint) +
            box(-38,-19,7,10,red) + box(-3,-19,7,10,red) + box(32,-19,7,10,red)) + grip(49,191), 0, glasses),
    ledger: portrait("checking a tabbed ledger", "brief", 4,
        at(168,172,10,box(-39,-45,76,90,deep,5,5) + box(-35,-40,8,81,sea) +
            box(-20,-24,45,28,wool,4,2) + line("M-12 -10H16",4) + box(29,-34,15,16,coral,3,2) +
            box(29,-12,15,16,gold,3,2) + box(29,10,15,16,mint,3,2)) + hoof(134,191,10), -12, glasses),
    chalk: portrait("showing a cleared board with a check mark", "ready", 4,
        boardAt(117,187,`<g stroke="${mint}">${tick}</g>` + box(32,19,18,6,white,2)) + grip(49,198)),
    bell: portrait("ringing a brass reminder bell", "working", -6,
        at(173,161,15,box(-9,-53,18,23,wood,5,3) + circle(0,35,12,ochre,5) +
            path("M-42 37V22H-33V-14L-17 -33H17L33 -14V22H42V37Z",gold,5) +
            fill("M16 -28L28 -13V24H11Z",ochre) + fill("M-25 7V-12L-12 -24V-13L-17 -6V7Z",wool) +
            line("M-31 22H31",4)) + hoof(139,189,14) + line("M205 125L215 114 M211 138L225 134",5), -9),
    queue: portrait("organizing a stack of review cards", "feedback", -5,
        at(146,172,-15,note) + at(171,177,6,note) + at(191,178,14,box(-27,-37,54,74,sea,5,3) +
            box(-18,-25,36,12,deep) + line("M-15 -3H15 M-15 10H7",4)) + hoof(140,193,12), -10),
    inbox: portrait("sorting papers into an inbox", "brief", 3,
        at(114,180,-9,box(-55,-35,110,48,paper,5,3) + line("M-41 -23H35 M-41 -10H11",4)) +
        path("M47 169H91L102 184H133L144 169H187V220H47Z",steel) + box(52,208,130,8,slate) +
        box(98,193,38,10,white,3,1) + grip(47,192)),
    roster: portrait("matching a pencil to an editor on the roster", "working", -2,
        at(168,171,12,box(-40,-44,80,88,blue,5,5) + box(-33,-37,66,74,white) +
            [-23,0,23].map(y => at(0,y,0,box(-24,-7,14,14,deep,0,2) + line("M-2 0H21",5))).join("")) +
        at(88,188,59,pencil) + hoof(73,196,-13) + hoof(193,198,10), -7),
    passcard: portrait("holding a clipped editor pass", "settings", 7,
        at(161,177,10,box(-53,-34,106,68,sky,5,5) + box(-18,-46,36,21,steel,4,2) +
            circle(-25,-9,11,blue,3) + path("M-42 22V13L-33 5H-16L-8 13V22Z",blue,3) +
            line("M5 -6L13 2L27 -13 M4 16H37",5)) + hoof(113,193,15), -4),
    bars: portrait("comparing editor workloads on a chart", "curious", 3,
        boardAt(117,186,box(-42,1,20,16,sky) + box(-10,-9,20,26,gold) + box(22,-18,20,35,mint)) + grip(53,194)),
    scales: portrait("balancing two review trays", "guide", -2,
        box(113,167,12,52,wood,5,2) + box(98,211,42,13,gold,4,2) +
        line("M37 200L57 161L77 200 M160 206L180 167L200 206",4) +
        line("M44 160L195 168",8) + box(109,156,19,19,gold,4,3) +
        path("M24 197H90L75 216H39Z",gold) + path("M147 201H213L198 220H162Z",gold) + hoof(117,192)),
    mail: portrait("bringing a sealed message", "feedback", -7, at(166,179,14,letter) + hoof(123,194,13), -8),
    headphones: portrait("listening through headphones", "curious", 4, hoof(45,152,12), 3,
        path("M32 115V80L60 50H174L203 80V115H187V86L166 65H68L48 86V115Z",slate) +
        box(23,89,31,54,sea,5,6) + box(182,89,31,54,sea,5,6) + box(190,98,9,29,deep,0,3) + box(29,98,8,29,deep,0,3)),
    reply: portrait("looking toward a reply bubble", "feedback", -6,
        path("M144 68V29L155 18H212L223 29V77L212 88H173L153 105V88H144Z",sky,5) +
        fill("M154 50L177 31V43H190L202 52L207 71L189 58H177V68Z",ink) + hoof(154,173,23), -14),
    resolved: portrait("showing a check in a speech bubble", "ready", -6,
        path("M146 72V30L155 20H212L222 30V79L211 89H176L156 104V89H146Z",mint,5) + at(184,55,0,tick) +
        hoof(72,190,10), -12),

    // Workbench, preferences, monitor and morning brief.
    toolbox: portrait("opening a red toolbox", "feedback", -3,
        path("M75 173V146H98V138H137V146H157V173H145V155H86V173Z",slate,4) +
        box(39,164,157,56,red,5,5) + box(36,155,163,30,coral,5,4) +
        box(57,174,20,20,steel,4,3) + box(156,174,20,20,steel,4,3) + grip(40,185)),
    measure: portrait("checking a carpenter’s square", "curious", 4,
        at(163,171,13,path("M-44 46V20H17V-54H43V46Z",gold) +
            line("M-30 23V29 M-12 23V34 M6 23V29 M19 6H27 M19 -10H32 M19 -26H27 M19 -42H32",4)) +
        hoof(136,197,14),-8),
    screwdriver: portrait("carrying a red screwdriver", "ready", -7,
        at(170,142,28, path("M-7 13V-50L-11 -64L-8 -78H8L11 -64L7 -50V13Z",steel,5) +
            path("M-18 8H18V23L13 28L19 42V67L9 77H-9L-19 67V42L-13 28L-18 23Z",coral,5) +
            box(-7,41,14,27,red,0,3)) + hoof(151,186,20), -10),
    sliders: portrait("adjusting three settings sliders", "guide", -4,
        at(165,172,8,box(-51,-42,102,84,slate,6,6) +
            [-21,0,21].map((y,i)=>line(`M-36 ${y}H36`,6) + box([-26,12,-9][i],y-8,17,16,[mint,gold,sky][i],3,2)).join("")) +
        hoof(124,184,-22), -9),
    gear: portrait("turning a brass gear", "working", -5,
        at(172,165,12, path("M-12 -50H12V-39L19 -36L28 -44L44 -28L36 -19L39 -12H50V12H39L36 19L44 28L28 44L19 36L12 39V50H-12V39L-19 36L-28 44L-44 28L-36 19L-39 12H-50V-12H-39L-36 -19L-44 -28L-28 -44L-19 -36L-12 -39Z",gold) +
            circle(0,0,28,ochre,4) + circle(0,0,18,deep,5)) + hoof(130,193,12), -10),
    monitor: portrait("watching a system health trace", "guide", 0,
        boardAt(117,185,`<g stroke="${mint}">${line("M-47 5H-23L-12 -15L4 15L20 -6L27 5H47",6)}</g>`) + grip(49,191), 0, glasses),
    terminal: portrait("at a little terminal with a bright cursor", "hold", 4,
        box(49,151,136,65,slate,5,5) + box(58,159,118,47,ink) +
        `<g stroke="${mint}">${line("M78 170L93 183L78 194 M107 194H132",6)}</g>` +
        path("M38 206H196L188 221H46Z",steel) + grip(43,189), 0, glasses),
    newspaper: portrait("peering over a folded newspaper", "brief", -2,
        path("M31 139L114 154L202 140V206L115 222L31 205Z",paper) + line("M115 155V220",4) +
        at(43,152,10,box(0,0,57,9,slate) + box(0,16,24,23,deep) + line("M33 19H57 M33 31H57 M1 45H57",4)) +
        at(128,167,-10,box(0,0,58,10,coral) + line("M1 19H56 M1 32H56 M1 44H36",4)) + grip(33,180), 0, glasses),
    sunrise: portrait("checking the morning forecast", "ready", 5,
        at(169,170,8,box(-46,-40,92,80,sky,5,5) + circle(0,6,19,gold,4) +
            line("M-32 4H-28 M-22 -18L-18 -13 M0 -21V-30 M18 -13L23 -18 M28 4H32",5) +
            path("M-45 9H45V37H-45Z",deep,4) + box(-20,18,40,6,sea)) + hoof(129,191,14), -10),
    // Ready for publication and posted.
    check: portrait("raising a green check sign", "settings", 6,
        at(169,167,9,box(-44,-44,88,88,mint,6,10) + fill("M-40 15L-30 29H30L40 16V35L36 40H-36L-40 35Z","#239781") +
            group("scale(1.46)",tick)) + hoof(130,193,16),-8),
    seal: portrait("displaying a green approval ribbon", "guide", -4,
        at(174,165,13,path("M-29 6H29V50L14 38L0 53L-13 38L-29 50Z",deep) +
            path("M-37 -5L-29 -31L0 -42L29 -31L37 -5L29 20L0 29L-29 20Z",mint) + at(0,-6,1,tick)) +
        hoof(143,189,10),-12),
    trophy: portrait("holding a golden trophy", "ready", -5,
        at(171,166,8,box(-46,-38,92,35,"none",10,9) + `<g stroke="${gold}">${box(-46,-38,92,35,"none",4,9)}</g>` +
            path("M-31 -48H31V-10L19 8L8 14V33H24V42H-24V33H-8V14L-19 8L-31 -10Z",gold) +
            fill("M15 -45H27V-11L14 5L6 9Z",ochre) + box(-20,-38,8,24,wool) + box(-33,37,66,14,wood,5,2)) +
        hoof(145,200,10), -10),
    medal: portrait("wearing a gold medal", "settings", 0,
        path("M42 147L71 159L115 190L167 153L195 144L165 185L115 210L66 183Z",blue) +
        circle(116,190,34,gold,5) + circle(116,190,23,ochre,3) +
        fill("M116 173L122 185L135 187L125 196L127 207L116 201L105 207L107 196L97 187L110 185Z",wool) + grip(61,179)),
    pauseflag: portrait("waving an amber pause flag", "hold", -4,
        flag(gold) + box(185,75,10,29,ink) + box(204,75,10,29,ink), -22),
    padlock: portrait("keeping a steel lock closed", "hold", -6,
        at(61,178,-7,path("M-32 -9V-37L-18 -52H18L32 -37V-9H17V-31L12 -36H-12L-17 -31V-9Z",steel,5) +
            box(-43,-12,86,57,slate,5,6) + box(-39,-8,78,44,steel,0,4) +
            circle(0,8,10,ink,2) + fill("M-5 8H5L9 28H-9Z",ink)) + hoof(97,192,-10), 18),

    // Testing, running jobs and an empty queue.
    flask: portrait("wearing goggles and inspecting a green flask", "working", -4,
        at(174,167,12,path("M-15 -50H15V-6L39 28V40L30 47H-30L-39 40V28L-15 -6Z",glass,5) +
            fill("M-31 23L-18 5L0 11L18 4L34 29V37L28 42H-28L-34 37V28Z",mint) +
            box(-21,-54,42,13,steel,4,3) + box(-11,-34,7,25,white) + circle(-10,27,6,glass,0) + circle(13,20,4,white,0)) +
        hoof(136,191,11), -10, goggles),
    lever: portrait("switching a lever on a test block", "curious", 4,
        path("M118 158L153 137H218L187 158Z",steel) + path("M187 158L218 137V193L187 214Z",slate) +
        box(118,158,69,56,"#839ab3",5) + box(130,171,21,13,steel) + box(157,192,18,11,slate) +
        path("M145 143L155 135H188L178 145Z",ink) + at(165,145,34,box(-8,-63,16,63,wood,5,1) + box(-13,-71,26,20,steel,5,3)) +
        hoof(126,192,11), -13),
    torch: portrait("testing with a lit redstone torch", "settings", -6,
        at(179,147,17,box(-10,-12,20,81,wood,5) + box(-17,-29,34,27,red,5) +
            path("M-26 -18V-57H-15V-70H15V-57H26V-18H14V-9H-14V-18Z","#ff5647") +
            box(-13,-55,26,30,gold) + box(-7,-46,14,18,white) + box(-5,0,5,40,shade)) + hoof(159,189,17),-14, goggles),
    scope: portrait("following a square wave on a signal monitor", "feedback", 0,
        box(107,139,113,73,slate,5,6) + box(115,148,79,54,ink,0,3) +
        `<g stroke="${mint}">${line("M122 186H138V161H164V186H186",6)}</g>` +
        box(201,155,11,11,gold,3) + box(201,179,11,11,coral,3) + hoof(114,191,15),-10),
    testPass: portrait("in lab goggles holding a green check mark", "ready", -5,
        resultSign(mint, tick), -13, goggles),
    testFail: portrait("in lab goggles holding a red cross", "feedback", 4,
        resultSign(coral, line("M-15 -15L15 15 M-15 15L15 -15",10)), -13, goggles),
    testMixed: portrait("in lab goggles holding an amber plus and minus sign", "curious", 8,
        resultSign(gold, line("M-15 -9H15 M0 -22V4 M-15 17H15",8)), -13, goggles),
    helmet: portrait("working in a hard hat with a hammer", "settings", -4,
        at(178,157,22,box(-9,-27,18,88,wood,5) + path("M-40 -43H16L37 -26V-15L12 -22V-9H-40Z",steel) +
            fill("M-35 -21H6V-14H-35Z",slate) + box(-33,-38,17,6,white)) + hoof(163,191,20), -8, hardHat),
    piston: portrait("checking a moving piston", "working", -4,
        box(136,173,77,46,slate,5) + box(143,189,64,10,steel) + box(157,179,13,36,steel) +
        box(135,166,79,18,steel,5) + box(163,141,22,28,wood,5) +
        box(125,130,99,22,ochre,5,3) + box(130,134,89,7,gold) + box(135,130,14,22,steel,4) + box(199,130,14,22,steel,4) +
        hoof(135,192,-15), -11, hardHat),
    pillow: portrait("napping on a blue pillow", "rest", 10,
        path("M34 162L55 170Q118 156 182 170L201 162L196 187L202 212L182 209Q116 231 55 209L32 216L39 190Z",sky,5) +
        fill("M41 205L55 200Q121 214 178 198L195 202L180 205Q116 227 54 204L41 210Z",blue) + grip(60,174)),
    tea: portrait("relaxing with a cup of hot tea", "rest", -4,
        at(160,181,6,path("M20 -20H56V14H21V4H46V-9H20Z",wool,4) + path("M-41 -28H36V14L22 32H-28L-41 14Z",sea) +
            box(-43,-32,81,11,wool,4,3) + line("M15 -22V-9",3) + box(8,-10,15,18,gold,3,1) +
            path("M-16 -41Q-26 -53 -15 -69 M7 -41Q-3 -53 7 -69","none",6)) +
        hoof(121,187,16), -14),
    // Imports, help and change proposals.
    scroll: portrait("reading an unrolled scroll", "hold", 4,
        at(117,178,-5,box(-64,-30,128,67,wool,5) + line("M-38 -11H34 M-38 3H11 M-38 17H19",4) +
            box(-72,-36,22,79,shade,5,6) + box(50,-36,22,79,shade,5,6) + box(21,-13,22,24,coral,4,4)) +
        grip(45,189), 0, glasses),
    bookmark: portrait("marking a page in a red handbook", "feedback", -4,
        at(164,172,15,box(-38,-43,77,86,paper,5,5) + box(-38,-47,69,79,coral,5,4) +
            box(-33,-42,8,69,red,0,1) + box(-15,-31,33,16,wool,3) +
            path("M5 33H23V53L14 46L5 53Z",sea,4)) + hoof(128,188,-15),-8),
    hopper: portrait("loading papers into an archive hopper", "working", -7,
        at(169,127,15,box(-29,-31,58,61,paper,5,2) + line("M-18 -17H13 M-18 -5H4",4)) +
        path("M120 147H220V169L193 190V214H157V190L120 169Z",slate) +
        box(118,143,104,25,steel,5,1) + box(126,150,87,6,white) + hoof(139,184,9), -13),
    parcel: portrait("packing a bundle of archive documents", "guide", -3,
        box(52,162,129,57,shade,5,2) + box(53,188,127,23,white,3,1) +
        box(45,151,142,25,wool,5,1) + box(101,152,28,67,coral,5,1) + box(110,158,9,53,red) + grip(49,186)),
    map: portrait("tracing a route on a folded map", "brief", 4,
        path("M35 154L87 166L144 148L198 158V215L145 205L87 223L35 212Z",wool) +
        fill("M39 172L60 179L74 170L92 176L110 167L121 183L92 200L67 194L39 206Z",mint) +
        fill("M113 162L142 153L146 201L130 206L114 197L128 183Z",sky) + line("M88 167V220 M144 150V204",3) +
        `<g stroke="${red}">${line("M155 167L176 189 M176 167L155 189",6)}</g>` + grip(41,194)),
    bulb: portrait("raising a glowing idea bulb", "working", -6,
        at(176,150,14,path("M-19 29L-34 10V-16L-19 -32H19L34 -16V10L19 29V39H-19Z",gold) +
            line("M-13 3L0 14L13 3 M0 14V35",4) + box(-20,33,40,25,steel,5,5) +
            line("M-17 45H17 M0 -45V-60 M-29 -39L-38 -52 M28 -39L37 -52",5) + gleam) +
        hoof(149,197,12), -15),

    alarm: portrait("checking a red alarm clock", "feedback", -5,
        at(168,168,9,path("M-34 -51H-14V-31L-41 -22L-47 -32Z M34 -51H14V-31L41 -22L47 -32Z",coral,5) +
            line("M-22 28L-35 46 M22 28L35 46",8) + circle(0,1,44,coral,5) + circle(0,1,34,paper,4) +
            line("M0 -23V2L19 13",6) + circle(0,1,5,ink,3)) + hoof(132,194,12),-9),
    shades: portrait("taking a break in square sunglasses", "guide", 5,
        hoof(164,124,23), 0, box(36,84,143,10,ink) +
        path("M43 91H99V112L91 121H51L43 113Z M112 91H168V112L160 121H120L112 113Z",ink) +
        fill("M53 111L69 93H77L61 111Z M66 111L82 93H88L72 111Z M122 111L138 93H146L130 111Z M135 111L151 93H157L141 111Z",steel)),
    sent: portrait("holding a reply marked complete", "settings", 5,
        at(158,177,6,letter) + circle(190,193,29,mint,5) + at(190,192,0,tick) + hoof(113,189,15), -7),
    binoculars: portrait("looking for the start of a conversation", "draft", 0,
        box(82,82,50,22,slate,5,3) + [67,145].map(x=>at(x,98,0,
            circle(0,0,36,slate,5) + circle(0,0,27,deep,4) + circle(0,0,17,ink,0) + gleam)).join("") +
        hoof(35,128,-33) + hoof(179,128,33)),
    sticky: portrait("looking at a suggestion on a sticky note", "curious", -5,
        at(169,167,8,path("M-45 -40H43V15L17 43H-45Z",gold) + path("M17 43V16H43Z",ochre,4) +
            line("M-29 -16H27 M-29 -1H17 M-29 14H3",5) + box(-14,-47,28,15,sea,4,2)) + hoof(125,189,14), -10),
    paperclip: portrait("checking two clipped uploads", "brief", 5,
        at(146,173,-13,box(-38,-42,72,86,sky,5,2)) + at(178,166,8,note +
            line("M-7 -24V-44Q-7 -60 6 -60Q19 -60 19 -44V-16Q19 -2 7 -2Q0 -2 0 -14V-34",7)) +
        hoof(117,198,16), -10),
    package: portrait("opening an uploaded package", "feedback", -3,
        path("M69 174H167V219H69Z",ochre) + path("M69 173L45 146H95L116 173Z",gold) +
        path("M167 173L191 146H142L118 173Z",gold) + box(105,177,24,38,wool) +
        hoof(56,171,-30) + hoof(180,171,30)),
    ruler: portrait("holding a ruler and a pencil", "settings", -6,
        at(156,169,-27,box(-12,-60,24,117,gold,4,1) +
            [-46,-29,-12,5,22,39].map((y,i)=>box(-9,y,i%2?9:14,4,ink)).join("")) +
        at(176,170,39,pencil) + hoof(150,195,21),-8),
    typewriter: portrait("typing a draft on a typewriter", "brief", -2,
        box(75,133,86,52,white,5,3) + line("M87 147H144 M87 158H116",4) + box(53,165,127,13,slate,5,2) +
        path("M56 175H178L191 218H43Z",deep) + box(46,211,142,12,sea,4,2) +
        [0,1].map(row=>Array.from({length:6},(_,i)=>box(66+i*17+row*4,182+row*13,11,8,paper,1,1)).join("")).join("") + grip(43,192)),
};
