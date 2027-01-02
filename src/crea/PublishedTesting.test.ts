import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";
import { RepositoryConfigs } from "../archive/RepositoryConfigs.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import type { Submission } from "../submissions/Submission.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import type { CreaRecordState } from "./CreaRecord.js";
const { testingDisplayChanged, testingSection, withTesting, publishedTesting, refreshPublishedTesting } = await import("./PublishedTesting.js");
const { recordLink } = await import("./FindingOverview.js");

const counts = {pass:1, fail:0, mixed:0, unrated:0, unknown:0, invalid:0, changed:0, superseded:2, untested:0};
const file = {name:"FLS010_Sorter.litematic",id:"upload",hash:"a".repeat(64)};
const record = {id:"A".repeat(22),people:1,timelines:2,conversations:1,lastActivity:123,counts,files:[file]};
const post = {threadId:"forum-post",forumId:"forum",threadURL:"https://example.com/post",continuingMessageIds:["files"],uploadMessageId:"uploads"};
const entry = {attachments:[file],post,id:"submission"} as unknown as ArchiveEntryData;
const entryPath = "Archive/FLS_sorters/FLS010_Test sorter";
function fixture() {
    const holder = fakeGuild();
    const config = holder.getConfigManager();
    config.setConfig(GuildConfigs.GITHUB_REPO_URL, "https://github.com/Owner/Archive.git");
    config.setConfig(GuildConfigs.CREA_FEATURES,["testWithCrea","publishToCrea"]);
    Object.assign(holder,{getBot:()=>({getCreaGrantKey:()=>true}),getRepositoryManager:()=>({getConfigManager:()=>config})});
    const section = (info: CreaRecordState | null, exported = false) => testingSection(holder, entry, entryPath, "main", info, exported);
    return {holder,config,section};
}

test("Testing uses current pass/fail evidence and links the public copy only after export",()=>{
    const {config,section} = fixture();
    assert.equal(section(null),undefined);
    assert.equal(section({...record,timelines:0,counts:undefined}),undefined);
    const pending = section(record)!;
    assert.match(pending.text,/^## Testing\n\*\*Crea · Passed\*\*/);
    assert.ok(pending.text.includes(recordLink(record.id)));
    assert.doesNotMatch(pending.text,/githubusercontent|Open in Crea|Download session|mixed/);
    const saved = section(record,true)!;
    assert.ok(saved.text.length <= pending.reserve);
    assert.match(saved.text,/\[Open in Crea\]/);
    assert.ok(saved.text.includes("[Download session](<https://media.githubusercontent.com/media/Owner/Archive/refs/heads/main/Archive/FLS_sorters/FLS010_Test%20sorter/crea/session.crea.zip>)"));
    assert.match(section({...record,counts:{...counts,fail:1,mixed:3}})!.text,/Failed · 1 of 2 checks failed/);
    assert.match(section({...record,counts:{...counts,pass:0,mixed:1}})!.text,/Inconclusive/);
    const stale = section({...record,files:[{...file,hash:"b".repeat(64)}]})!;
    assert.match(stale.text,/retest needed/);
    assert.doesNotMatch(stale.text,/Passed/);
    config.setConfig(RepositoryConfigs.LFS_EXTENSIONS,[]);
    const standalone = section(null,true)!;
    assert.match(standalone.text,/raw\.githubusercontent\.com/);
    assert.doesNotMatch(standalone.text,/Testing record|Passed/);
});

test("an export updates only the generated suffix, within the message budget, without rewriting user text",()=>{
    const {section} = fixture();
    const before = section(record)!;
    const saved = section(record,true)!;
    const later = section({...record,counts:{...counts,pass:0,fail:1,untested:1}},true)!;
    const prefix = "## Testing\nNotes from the author\n\n**Files**\n• Link · 1.20.1";
    const newPost = withTesting(prefix,before)!;
    const linked = withTesting(newPost,saved)!;
    assert.equal(linked,prefix+"\n\n"+saved.text);
    assert.equal(withTesting(linked,saved),linked);
    assert.equal(withTesting(linked,later),prefix+"\n\n"+later.text);
    assert.equal(withTesting(later.text,saved),saved.text);
    const custom = "## Testing\n**Crea · demo**\n[Testing record](<https://example.com/mine>)";
    assert.equal(withTesting(custom,before),custom+"\n\n"+before.text);
    const full = "x".repeat(2000-saved.compact.length-2);
    assert.equal(withTesting(full,saved),full+"\n\n"+saved.compact);
    assert.equal(withTesting(full+"x",saved),undefined);
    assert.equal(withTesting(full+"\n\n"+saved.compact,saved),full+"\n\n"+saved.compact);
});

test("a completed export edits the tracked final bot message in place and restores an archived thread",async t=>{
    const folder = await fs.mkdtemp(path.join(process.cwd(),".published-testing-"));
    t.after(()=>fs.rm(folder,{recursive:true,force:true}));
    const {holder,config} = fixture();
    const subConfig = holder.getBotState();
    subConfig.setConfig(C.STATUS,SubmissionStatus.ACCEPTED);
    subConfig.setConfig(C.POST,post);
    subConfig.setConfig(C.CREA_RECORD,record);
    const submission = {getGuildHolder:()=>holder,getConfigManager:()=>subConfig,getId:()=>entry.id} as unknown as Submission;
    const edits: unknown[] = [], archived: boolean[] = [];
    const message = {id:"files",channelId:post.threadId,author:{id:"bot"},content:"Schematic",edit:async (body:{content:string})=>{
        edits.push(body);
        message.content = body.content;
    }};
    const thread = {id:post.threadId,isThread:()=>true,guildId:holder.getGuildId(),parentId:post.forumId,ownerId:"bot",
        client:{user:{id:"bot"}},archived:true,locked:false,setArchived:async (state:boolean)=>archived.push(state),
        messages:{fetch:async (options:{message:string})=>{assert.equal(options.message,message.id);return message;}}};
    let failed = false;
    Object.assign(holder,{
        getGuild:()=>({channels:{fetch:async ()=>thread}}),
        getRepositoryManager:()=>({getConfigManager:()=>config,getBranchName:()=>"main",getLastPushError:()=>failed?{}:null,
            withRepoLock:(action:()=>unknown)=>action(),
            findEntryBySubmissionId:async ()=>({channelRef:{path:path.dirname(entryPath)},entryRef:{path:path.basename(entryPath)},
                entry:{getData:()=>entry,getFolderPath:()=>folder}})}),
    });
    await fs.mkdir(path.join(folder,"crea"));
    await fs.writeFile(path.join(folder,"crea/index.json"),"{}");
    const render = ()=>publishedTesting(holder,entry,folder,entryPath,"main",record);
    assert.doesNotMatch((await render())!.text,/Download session/);
    await fs.writeFile(path.join(folder,"crea/session.crea.zip"),"copy");
    failed = true;
    await refreshPublishedTesting(submission);
    failed = false;
    message.author.id = "other";
    await refreshPublishedTesting(submission);
    message.author.id = "bot";
    thread.locked = true;
    await refreshPublishedTesting(submission);
    thread.locked = false;
    assert.equal(edits.length,0);
    await refreshPublishedTesting(submission);
    await refreshPublishedTesting(submission);
    assert.equal(edits.length,1);
    assert.deepEqual(archived,[false,true]);
    assert.match(message.content,/^Schematic\n\n## Testing\n/);
    assert.match(message.content,/Download session/);
    assert.deepEqual(Object.keys(edits[0] as object).sort(),["allowedMentions","content"]);
    subConfig.setConfig(C.CREA_RECORD,{...record,counts:{...counts,fail:1}});
    await refreshPublishedTesting(submission);
    assert.equal(edits.length,2);
    assert.match(message.content,/Failed/);
    subConfig.setConfig(C.STATUS,SubmissionStatus.RETRACTED);
    subConfig.setConfig(C.CREA_RECORD,record);
    await refreshPublishedTesting(submission);
    assert.equal(edits.length,2);
    config.setConfig(GuildConfigs.CREA_FEATURES,[]);
    assert.equal(await render(),undefined);
});


test("a post ends with Testing after its files and makes space for export links without altering archive data",async t=>{
    const { buildPostChunks } = await import("../archive/ArchivePost.js");
    const folder = await fs.mkdtemp(path.join(process.cwd(),".test-archive-post-"));
    t.after(()=>fs.rm(folder,{recursive:true,force:true}));
    const {holder,config} = fixture();
    const subConfig = holder.getBotState();
    subConfig.setConfig(C.CREA_RECORD,record);
    Object.assign(holder,{
        getSchemaStyles:()=>({}),getGuild:()=>({id:holder.getGuildId()}),
        getRepositoryManager:()=>({getConfigManager:()=>config,getBranchName:()=>"main"}),
        getSubmissionsManager:()=>({getSubmission:async()=>({getConfigManager:()=>subConfig})}),
    });
    const data = {...entry,code:"FLS010",name:"Sorter",authors:[],endorsers:[],images:[],updatedAt:1000,archivedAt:1000,
        records:{description:"A two-wide sorter"},references:[],author_references:[],styles:{},
        attachments:[{...file,description:"",contentType:"application/octet-stream",litematic:{version:"1.21",size:"5x6x2"},canDownload:true,path:"attachments/"+file.name,url:"https://example.org/a",timestamp:12}],
    } as unknown as ArchiveEntryData;
    const previous = JSON.stringify(data);
    const render = ()=>buildPostChunks(holder,data,entryPath,"main",null,folder);
    const before = await render();
    assert.match(before.at(-1)!.content,/## Files[\s\S]*## Testing\n\*\*Crea · Passed/);
    assert.doesNotMatch(before.at(-1)!.content,/Download session/);
    await fs.mkdir(path.join(folder,"crea"));
    await fs.writeFile(path.join(folder,"crea/index.json"),"{}");
    await fs.writeFile(path.join(folder,"crea/session.crea.zip"),"copy");
    const exported = await render();
    assert.equal(withTesting(before.at(-1)!.content,fixture().section(record,true)!),exported.at(-1)!.content);
    assert.ok(exported.every(chunk=>chunk.content.length <= 2000));
    assert.equal(JSON.stringify(data),previous);
    data.attachments[0].description = "x".repeat(1425);
    const split = await render();
    assert.match(split.at(-1)!.content,/^## Testing/);
    assert.ok(split.every(chunk=>chunk.content.length<=2000));
    assert.match(split.at(-2)!.content,/x{100}/);
    config.setConfig(GuildConfigs.CREA_FEATURES,[]);
    assert.ok((await render()).every(chunk=>!chunk.content.includes("## Testing")));
    assert.equal(testingDisplayChanged(record,{...record,conversations:21,lastActivity:4321}),false);
    assert.equal(testingDisplayChanged(record,{...record,counts:{...counts,fail:1}}),true);
});
