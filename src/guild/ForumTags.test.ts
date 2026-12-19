import assert from "node:assert/strict";
import { test } from "node:test";
import { chunkLines } from "../utils/StringUtils.js";
import { checkedForumTags, mergeForumTags, statusTags } from "./ForumTags.js";

test("required tags come first, keeping the forum's own copy; the forum's other tags follow", () => {
    const required = [{ name: "New" }, { name: "Locked" }];
    const available = [{ name: "Custom", id: "1" }, { name: "Locked", id: "2" }];
    assert.deepEqual(mergeForumTags(required, available), [{ name: "New" }, { name: "Locked", id: "2" }, { name: "Custom", id: "1" }]);
    assert.deepEqual(mergeForumTags(required, []), required);
});

test("lines join into messages that stay within the limit", () => {
    assert.deepEqual(chunkLines(["aa", "bb", "cc"], 6), ["aa\nbb\n", "cc\n"]);
    assert.deepEqual(chunkLines([], 6), []);
    assert.deepEqual(chunkLines(["toolong"], 6), ["toolon", "g\n"]);
});

test("a full forum keeps its tags and a status change uses only free thread slots",()=>{
    const tags=Array.from({length:20},(_,i)=>({id:String(i),name:"Tag "+i}));
    assert.throws(()=>mergeForumTags([{id:"new",name:"New"}],tags),/20 tags/);
    assert.equal(mergeForumTags([tags[4]],tags).length,20);
    assert.throws(()=>checkedForumTags([{name:"🦙".repeat(11)}]),/20/);
    assert.deepEqual(statusTags(["new","hold"],["one","two","three","four"]),["new","one","two","three","four"]);
    assert.deepEqual(statusTags(["new"],["1","2","3","4","5"]),["1","2","3","4","5"]);
    assert.deepEqual(statusTags(["new","new","hold"],["a","a","b"]),["new","hold","a","b"]);
});
