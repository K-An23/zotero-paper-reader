const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "..", "bootstrap.js"), "utf8");
const item = { attachmentHash: "a".repeat(32), getFilePathAsync: async () => "/test.pdf" };
function result() {
  return {
    purpose: "rich_layout_recognition", page_count: 2,
    pages: [
      { index: 0, text: "<｜ref｜>title<｜/ref｜><｜box｜>[[10,20,30,40]]<｜/box｜>Solar panels", finish_reason: "stop" },
      { index: 1, text: "P = 12 + 18 = 30", finish_reason: "stop" }
    ]
  };
}

function load(files = new Map()) {
  const requests = [];
  const api = vm.createContext({
    Blob, crypto: require("node:crypto").webcrypto, TextEncoder,
    File: {}, PathUtils: { profileDir: "/profile", join: path.posix.join, parent: path.posix.dirname, filename: path.posix.basename },
    IOUtils: {
      remove: async p => files.delete(p),
      exists: async p => files.has(p) || [...files.keys()].some(f => path.posix.dirname(f) === p),
      getChildren: async p => [...files.keys()].filter(f => path.posix.dirname(f) === p),
      stat: async () => ({ size: 16, lastModified: 1000 }), read: async () => Buffer.from("%PDF-test"),
      readUTF8: async p => {
        if (!files.has(p)) throw Object.assign(new Error("missing"), { name: "NotFoundError" });
        return files.get(p);
      },
      makeDirectory: async () => {},
      writeUTF8: async (p, data, opts) => { assert.equal(opts.tmpPath, p + ".tmp"); files.set(p, data); }
    },
    Zotero: { HTTP: { request: async (method, url, opts) => {
      assert.equal(method, "POST");
      const body = opts.body;
      requests.push({ url, body });
      assert.ok(!url.endsWith("/files"));
      if (url.endsWith("/tools/ocr")) return { response: result() };
      const content = JSON.parse(body).messages[1].content.at(-1).text.includes("TRANSLATION_COMPLETE")
        ? "translation\n[TRANSLATION_COMPLETE]" : "overview";
      return { response: { choices: [{ finish_reason: "stop", message: { content } }] } };
    } } }
  });
  vm.runInContext(source + "\nmarkdown = { parse: () => [] };", api);
  return { api, files, requests, cache: api.ocrPath(item.attachmentHash) };
}

test("translation preserves Markdown math and requires a final completion marker", async () => {
  const { api } = load();
  api.complete = async () => ({ choices: [{ finish_reason: "stop", message: { content: '# 译文\n\n$\\frac{a}{b}$\n[TRANSLATION_COMPLETE]' } }] });
  assert.equal(await api.requestDocumentTranslation([], "key"), '# 译文\n\n$\\frac{a}{b}$');
  api.complete = async () => ({ choices: [{ finish_reason: "stop", message: { content: 'private text' } }] });
  await assert.rejects(api.requestDocumentTranslation([], "key"), error => {
    assert.match(error.apiDetail, /completion_marker=false/);
    assert.doesNotMatch(error.apiDetail, /private text/);
    return true;
  });
});

test("reader article allows native selection and copies only its own selected text", () => {
  const { api } = load();
  const copied = [];
  api.Components = {
    interfaces: {},
    classes: { "@mozilla.org/widget/clipboardhelper;1": {
      getService: () => ({ copyString: text => copied.push(text) })
    } }
  };
  const handlers = {};
  const paragraph = {};
  const selection = { anchorNode: paragraph, focusNode: paragraph, isCollapsed: false, toString: () => "选中的译文" };
  const article = api.createCopyableArticle({
    createElement: () => ({
      addEventListener: (name, fn) => { handlers[name] = fn; },
      contains: node => node === paragraph
    }),
    getSelection: () => selection
  });
  assert.equal(article.tabIndex, 0);
  const down = new Event("pointerdown", { cancelable: true });
  handlers.pointerdown(down);
  assert.equal(down.cancelBubble, true);
  assert.equal(down.defaultPrevented, false);

  function copy() {
    const event = Object.assign(new Event("keydown", { cancelable: true }), { key: "c", ctrlKey: true });
    handlers.keydown(event);
    return event.defaultPrevented;
  }
  assert.equal(copy(), true);
  selection.isCollapsed = true;
  assert.equal(copy(), false);
  selection.isCollapsed = false;
  selection.focusNode = {};
  assert.equal(copy(), false);
  assert.deepEqual(copied, ["选中的译文"]);
});

test("OCR sends two form fields and shares one upload across windows and restarts", async () => {
  const { api, requests, cache, files } = load();
  const [first, second] = await Promise.all([1, 2].map(() => api.recognizePDF(item, item.attachmentHash, "test", () => {})));
  assert.equal(first, second);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://api.deepseek.com/v1/tools/ocr");
  const form = await requests[0].body.text();
  assert.deepEqual([...form.matchAll(/ name="(.*?)"/g)].map(m => m[1]), ["purpose", "file"]);
  assert.match(form, /rich_layout_recognition/);
  assert.match(form, /%PDF-test/);
  assert.deepEqual(JSON.parse(files.get(cache)), result());
  const fresh = load(files);
  assert.equal((await fresh.api.recognizePDF(item, item.attachmentHash, "test", () => {})).page_count, 2);
  assert.equal(fresh.requests.length, 0);
  assert.notEqual(api.ocrPath("b".repeat(32)), cache);
});

test("translation then overview use one OCR upload and identical document prefixes", async () => {
  const { api, files, requests } = load();
  const dest = api.getCachePath(item.attachmentHash);
  await api.translate(item, dest, "test");
  assert.equal(JSON.parse(files.get(dest)).parts[0], "translation");
  const content = await api.prepareDocument(item, null, "test", null, () => assert.fail("second upload"));
  assert.equal(await api.requestDocumentOverview(content, "test"), "overview");
  assert.equal(requests.length, 3);
  const [a, b] = requests.slice(1).map(({url, body}) => {
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    assert.doesNotMatch(body, /file_id|｜box｜|｜ref｜/);
    const messages = JSON.parse(body).messages;
    assert.match(messages[1].content[0].text, /Solar panels\n\nP = 12 \+ 18 = 30/);
    return messages;
  });
  assert.deepEqual(a[0], b[0]);
  assert.deepEqual(a[1].content.slice(0, -1), b[1].content.slice(0, -1));
  assert.notDeepEqual(a[1].content.at(-1), b[1].content.at(-1));
  assert.equal(JSON.parse(requests[2].body).max_tokens, 393216);
});

test("overview truncation reports usage diagnostics and uses maximum output limit", async () => {
  const { api, requests } = load();
  api.Zotero.HTTP.request = async (_, url, opts) => {
    requests.push({ url, body: JSON.parse(opts.body) });
    return {
      response: {
        choices: [{ finish_reason: "length", message: { content: "partial overview" } }],
        usage: { prompt_tokens: 12345, completion_tokens: 393216 }
      }
    };
  };
  await assert.rejects(
    api.requestDocumentOverview([{ type: "text", text: "<ocr_document>body</ocr_document>" }], "test"),
    error => /输出上限/.test(error.message)
      && error.apiDetail.includes("completion_tokens=393216")
      && error.apiDetail.includes("prompt_tokens=12345")
      && error.apiDetail.includes("response_chars=16")
  );
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.max_tokens, 393216);
});

test("overview first, then translation after restart skips OCR", async () => {
  const { api, files, requests } = load();
  const source = await api.prepareDocument(item, null, "test", null, () => {});
  await api.requestDocumentOverview(source, "test");
  assert.equal(requests.length, 2);
  const next = load(files);
  const dest = api.getCachePath(item.attachmentHash);
  await next.api.translate(item, dest, "test");
  assert.equal(next.requests.length, 1);
  assert.equal(next.requests[0].url, "https://api.deepseek.com/chat/completions");
  assert.equal(JSON.parse(files.get(dest)).parts[0], "translation");
});

test("HTTP 200 errors, missing pages, truncation, duplicates and empty input do not poison retry", async () => {
  const { api, files, cache } = load();
  const bad = result(); bad.pages[1].finish_reason = "length";
  const duplicate = result(); duplicate.pages[1].index = 0;
  const empty = result(); empty.pages.forEach(p => { p.text = ""; });
  for (const data of [{ error: { message: "timeout" } }, { ...result(), page_count: 3 }, bad, duplicate, empty]) {
    api.sendPDF = async () => data;
    await assert.rejects(api.recognizePDF(item, item.attachmentHash, "test", () => {}), /OCR/);
    assert.equal(files.size, 0);
  }
  files.set(cache, "{");
  api.sendPDF = async () => result();
  await api.recognizePDF(item, item.attachmentHash, "test", () => {});
  assert.deepEqual(JSON.parse(files.get(cache)), result());
});

test("file changes during recognition cannot write stale OCR", async () => {
  const { api, requests, files, cache } = load();
  const changed = { ...item };
  api.sendPDF = async () => { changed.attachmentHash = "b".repeat(32); return result(); };
  await assert.rejects(api.recognizePDF(changed, changed.attachmentHash, "test", () => {}), /已更改/);
  assert.equal(files.size, 0);
});

test("cancelled translation and failed chat never replace a previous result or lose OCR", async () => {
  const { api, files, cache, requests } = load();
  const dest = api.getCachePath(item.attachmentHash);
  files.set(dest, JSON.stringify({total:1, parts:["old"]}));
  const job = { cancelled: false };
  const source = await api.prepareDocument(item, null, "test", dest, () => { job.cancelled = true; }, job);
  assert.equal(source, undefined);
  assert.equal(requests.length, 1);
  assert.ok(files.has(cache));
  api.requestDocumentTranslation = async () => { throw Object.assign(new Error("chat failed"), {status:404}); };
  await api.translate(item, dest, "test");
  assert.equal(JSON.parse(files.get(dest)).parts[0], "old");
  assert.ok(files.has(cache));
  assert.equal(requests.length, 1);
});

test("interleave local figure crops at the OCR anchors and reject invalid coordinates", async () => {
  const { api } = load();
  const figure = "<｜ref｜>image<｜/ref｜><｜box｜>[[174,437,513,703]]<｜/box｜>";
  const url = "data:image/png;base64,abcd";
  api.cropFigures = async (_, page, boxes) => {
    assert.equal(page, 0);
    assert.equal(JSON.stringify(boxes), "[[174,437,513,703]]");
    return [url];
  };
  const content = await api.documentContent([{index:0,text:"before" + figure + "caption"}]);
  assert.match(content[0].text, /before/);
  assert.equal(content[1].image_url.url, url);
  assert.match(content[2].text, /caption/);
  await assert.rejects(api.documentContent([{index:0,text:figure.replace("703", "1703")}]), /坐标/);
});

test("Windows keeps plugin results under D, scoped by Zotero profile", () => {
  const { api } = load();
  api.Zotero.isWin = true;
  api.PathUtils = { profileDir: "C:\\Profiles\\work", filename: path.win32.basename, join: path.win32.join };
  let driveExists = true;
  api.Components = {
    interfaces: { nsIFile: {} },
    classes: { "@mozilla.org/file/local;1": { createInstance: () => ({
      initWithPath: value => assert.equal(value, "D:\\"),
      exists: () => driveExists
    }) } }
  };
  assert.equal(api.dataRoot(), "D:\\zotero_data\\deepseek-pdf-reader\\work");
  assert.ok(api.ocrPath("abc").startsWith(api.dataRoot()));
  assert.ok(api.historyPath({libraryID:1,key:"TEST"}).startsWith(api.dataRoot()));
  driveExists = false;
  assert.equal(api.dataRoot(), "C:\\Profiles\\work\\deepseek-pdf-reader");
});

test("legacy Markdown coexists with timestamped revisions and persistent pin", async () => {
  const { api, files } = load();
  const paper = { libraryID: 1, key: "PAPER" };
  const dir = api.historyPath(paper);
  files.set(dir + ".ai.md", "old AI");
  files.set(dir + ".md", "old note");
  const ai = await api.addVersion(paper, "new AI", true);
  files.set(dir + "/display.txt", ai);
  const edit = await api.addVersion(paper, "new note", false, ai);
  await assert.rejects(api.addVersion(paper, "stale", false, ai), /更新/);
  const { rows, pin } = await load(files).api.versions(paper);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].id, edit);
  assert.equal(rows.filter(r => r.ai).length, 2);
  assert.equal(pin, ai);
  assert.equal(files.get(dir + ".md"), "old note");
  files.set(dir + "/display.txt", "");
  assert.equal((await api.versions(paper)).pin, "");
});

test("CBC reuses OCR or local extraction without official API calls", async () => {
  const { api, files, requests, cache } = load();
  let extracts = 0;
  api.Zotero.PDFWorker = { getFullText: async () => { extracts++; return {text:"Local content"}; } };
  const key = { cbc: "deepseek-v4.1-flash" };
  const prepare = () => api.prepareDocument(item, null, key, null, () => {});
  assert.match((await prepare())[0].text, /Local content/);
  await prepare();
  assert.equal(extracts, 1);
  files.set(cache, JSON.stringify(result()));
  const source = await prepare();
  assert.match(source[0].text, /Solar panels/);
  api.callCBC = async (model, messages) => {
    assert.equal(model, key.cbc);
    assert.match(messages[1].content[0].text, /Solar panels/);
    return "ok\n[TRANSLATION_COMPLETE]";
  };
  assert.equal(await api.requestDocumentTranslation(source, key), "ok");
  assert.equal(requests.length, 0);
});

test("chat includes page and quote only as context, last 8 turns and current question", () => {
  const { api } = load();
  const history = Array.from({length:10}, (_,i) => ({question:"ask-"+i,answer:"answer-"+i}));
  const messages = api.chatMessages([{type:"text",text:"paper"}], history,
    {question:"explain",quote:{text:"selected passage",page:"15"}});
  assert.equal(messages.length, 18);
  assert.equal(messages[1].content[0].text, "paper");
  assert.match(messages[1].content.at(-1).text, /ask-2/);
  assert.equal(messages.at(-2).content, "answer-9");
  assert.match(messages.at(-1).content, /15.*\nselected passage[\s\S]*explain/);
});

test("invalid OCR saves only a scoped file reference, reused before OCR even across restarts", async () => {
  const { api, files, requests } = load();
  const bad = result(); bad.pages[1].finish_reason = "length";
  let scans = 0;
  api.sendPDF = async () => { scans++; return bad; };
  const original = api.Zotero.HTTP.request;
  api.Zotero.HTTP.request = async (method, url, opts) => {
    if (url.endsWith("/files")) {
      requests.push({ url, body: opts.body });
      return { response: { id: "file-api-abc", expires_at: Math.floor(Date.now() / 1000) + 3600 } };
    }
    return original(method, url, opts);
  };
  const dest = api.getCachePath(item.attachmentHash);
  const source = await api.prepareDocument(item, null, "test", dest, () => {});
  assert.equal(JSON.stringify(source), JSON.stringify([{ type: "file", file_id: "file-api-abc" }]));
  assert.match(source.warning, /OCR 错误.*第 2 页.*未保存到缓存/);
  assert.equal([...files.keys()].some(k => k.includes("deepseek-pdf-ocr")), false);
  const form = await requests.find(r => r.url.endsWith("/files")).body.text();
  assert.match(form, /expires_after\[seconds\]/);
  assert.equal(await api.requestDocumentOverview(source, "test"), "overview");
  const chat = JSON.parse(requests.at(-1).body);
  assert.equal(chat.messages[1].content[0].file_id, "file-api-abc");
  // A reused temporary file is not uploaded twice.
  await api.prepareDocument(item, null, "test", dest, () => {});
  assert.equal(requests.filter(r => r.url.endsWith("/files")).length, 1);
  assert.equal(scans, 1);
  const next = load(files);
  const reused = await next.api.prepareDocument(item, null, "test", null, () => {});
  assert.equal(reused[0].file_id, "file-api-abc");
  assert.equal(next.requests.length, 0);
  const ref = await api.fileRefPath(item.attachmentHash, "test");
  assert.deepEqual(Object.keys(JSON.parse(files.get(ref))).sort(), ["expires", "id"]);
  assert.notEqual(ref, await api.fileRefPath(item.attachmentHash, "other-key"));
  files.set(ref, JSON.stringify({id:"file-api-old",expires:1}));
  assert.equal(await api.cachedFile(ref), null);
  assert.equal(files.has(ref), false);
  // Network and account errors are not OCR validation failures and must not trigger a second upload.
  api.sendPDF = async () => { throw new Error("DeepSeek API 余额不足。"); };
  const other = { ...item, attachmentHash: "c".repeat(32) };
  await assert.rejects(api.prepareDocument(other, null, "test", null, () => {}), /余额/);
});

test("80 OCR pages use a single full translation request at the maximum output limit", async () => {
  const { api, files, requests, cache } = load();
  const dest = api.getCachePath(item.attachmentHash);
  const pages = Array.from({ length: 80 }, (_, index) => ({ index, text: "page-" + (index + 1) + ";", finish_reason: "stop" }));
  files.set(cache, JSON.stringify({ ...result(), page_count: pages.length, pages }));
  assert.ok((await api.translate(item, dest, "test")).done);
  assert.equal(requests.length, 1);
  const body = JSON.parse(requests[0].body);
  assert.equal(body.max_tokens, 393216);
  const input = body.messages[1].content[0].text;
  assert.deepEqual(input.match(/page-\d+;/g), pages.map(p => p.text));
  assert.deepEqual(JSON.parse(files.get(dest)), { total: 1, parts: ["translation"] });
});

test("file ID translation never splits or retries a truncated response", async () => {
  const { api, files, requests } = load();
  const dest = api.getCachePath(item.attachmentHash);
  const ref = await api.fileRefPath(item.attachmentHash, "test");
  files.set(ref, JSON.stringify({ id: "file-api-active", expires: Date.now()/1000 + 3600 }));
  api.Zotero.HTTP.request = async (_, url, opts) => {
    requests.push({ url, body: JSON.parse(opts.body) });
    return { response: { choices: [{ finish_reason: "length", message: { content: "partial" } }] } };
  };
  assert.match((await api.translate(item, dest, "test")).error.message, /截断/);
  assert.equal(requests.length, 1);
  assert.ok(requests[0].url.endsWith("/chat/completions"));
  assert.equal(requests[0].body.max_tokens, 393216);
  assert.equal(requests[0].body.messages[1].content[0].file_id, "file-api-active");
  assert.equal(files.has(dest), false);
});

test("batch resolves parent and PDF, skips existing results, continues on failures and can stop", async () => {
  const { api, files } = load();
  const pdf = id => ({...item, id, key:"id"+id, libraryID:1, attachmentHash:String(id).repeat(32),
    isPDFAttachment:()=>true, getField:()=>"name"+id});
  const a = pdf(1), b = pdf(2), c = pdf(3);
  const parent = { isPDFAttachment:()=>false, isRegularItem:()=>true, getBestAttachment:async()=>a, getField:()=>"parent" };
  files.set(api.getCachePath(b.attachmentHash), JSON.stringify({total:1,parts:["old"]}));
  const broken = {...pdf(4), attachmentHash:""};
  const batch = await api.runBatch([broken,parent,a,b,c],"translation","test",{},()=>{});
  assert.equal(batch.done,2);
  assert.equal(batch.skipped,2);
  assert.equal(batch.failed.length,1);
  const job = {};
  const stop = await api.runBatch([a,b,c],"overview","test",job,()=>{job.cancelled=true;});
  assert.equal(stop.done,1);
  const rest = await api.runBatch([a,b,c],"overview","test",{},()=>{});
  assert.equal(rest.skipped,1);
  assert.equal(rest.done,2);
});

test("SSE chatEvents streams split chunks incrementally, handles cancellation and rejects truncated streams", () => {
  const { api } = load();
  const emitted = [];
  const stream = { cancelled: false, emit: t => emitted.push(t) };
  const events = api.chatEvents(stream);
  let listener;
  const xhr = {
    status: 200,
    responseText: "",
    aborted: false,
    abort() { this.aborted = true; },
    addEventListener(type, fn) { if (type === "progress") listener = fn; }
  };
  events.observe(xhr);
  const chunks = [
    ": keep-alive\n\ndata: {\"choices\":[{\"delta\":{\"role\":\"assistant\",\"content\":\"你好\"}}]}\n\nda",
    "ta: {\"choices\":[{\"delta\":{\"content\":\"，世界\"}}]}\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"！\"},\"finish_reason\":\"stop\"}]}\n\n",
    "data: [DONE]\n\n"
  ];
  for (const part of chunks.slice(0, 2)) {
    xhr.responseText += part;
    listener();
  }
  assert.deepEqual(emitted, ["你好", "，世界", "！"]);
  xhr.responseText += chunks[2];
  assert.equal(events.finish(xhr.responseText), "你好，世界！");

  const truncated = api.chatEvents({ cancelled: false, emit: () => {} });
  assert.throws(() => truncated.finish("data: {\"choices\":[{\"delta\":{\"content\":\"半句\"}}]}\n\n"), /中断/);

  const stoppedStream = { cancelled: true, emit: () => assert.fail("emitted after cancel") };
  const stoppedEvents = api.chatEvents(stoppedStream);
  stoppedEvents.observe(xhr);
  stoppedStream.abort();
  assert.equal(xhr.aborted, true);
  assert.throws(() => stoppedEvents.finish(""), /已停止生成/);
});

test("cbcEvents extracts text_delta chunks across split JSONL lines and ignores thinking_delta", () => {
  const { api } = load();
  const emitted = [];
  const stream = { cancelled: false, emit: t => emitted.push(t) };
  const events = api.cbcEvents(stream);
  const raw = [
    JSON.stringify({ type: "system", subtype: "init", model: "deepseek-v4.1-flash" }),
    JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "secret" } } }),
    JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "第一段" } } }),
    JSON.stringify({ type: "stream_event", parent_tool_use_id: "tool1", event: { type: "content_block_delta", delta: { type: "text_delta", text: "ignored" } } }),
    JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "第二段" } } }),
    JSON.stringify({ type: "assistant", message: { model: "deepseek-v4.1-flash" } }),
    JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "第一段第二段" })
  ].join("\n");
  events.feed(raw.slice(0, 137));
  events.feed(raw.slice(137));
  const done = events.finish();
  assert.deepEqual(emitted, ["第一段", "第二段"]);
  assert.equal(done.model, "deepseek-v4.1-flash");
  assert.equal(done.result.result, "第一段第二段");
});

test("HTTP 400 exposes sanitized DeepSeek error details and flags 600-image limit across JSON and stream responses", async () => {
  const { api } = load();
  api.Zotero.HTTP.request = async () => {
    const xmlhttp = {
      responseType: "json",
      response: {
        error: {
          message: ".messages: Too many images: documents contain more than 600 images, the maximum number of images per request (request_id: 4d485254-baf7-4ec4)"
        }
      },
      get responseText() {
        throw new Error("XMLHttpRequest.responseText getter: responseText is only available if responseType is '' or 'text'.");
      }
    };
    throw { status: 400, xmlhttp };
  };
  await assert.rejects(
    api.deepSeekRequest("/chat/completions", "test", "{}", "application/json", 1000),
    err => err.status === 400 && err.tooManyImages === true && /超过.*600 张/.test(err.message) && !/request_id/.test(err.message)
  );

  // Even when responseType === "json" and response is null (e.g. non-JSON 502 gateway body), responseText getter must not throw
  api.Zotero.HTTP.request = async () => {
    const xmlhttp = {
      responseType: "json",
      response: null,
      get responseText() {
        throw new Error("XMLHttpRequest.responseText getter: responseText is only available if responseType is '' or 'text'.");
      }
    };
    throw { status: 502, xmlhttp };
  };
  await assert.rejects(
    api.deepSeekRequest("/chat/completions", "test", "{}", "application/json", 1000),
    err => err.status === 502 && /HTTP 502/.test(err.message) && !/responseText/.test(err.message)
  );

  api.Zotero.HTTP.request = async () => {
    throw {
      status: 400,
      xmlhttp: {
        responseText: JSON.stringify({ error: { message: "file expired for sk-secret12345 (request_id: abc-123)" } })
      }
    };
  };
  await assert.rejects(
    api.deepSeekRequest("/chat/completions", "test", "{}", "application/json", 1000, { cancelled: false, emit: () => {} }),
    err => err.status === 400 && !err.tooManyImages && /file expired for sk-\*\*\*/.test(err.message) && !/sk-secret/.test(err.message)
  );
});

test("overview, translation and chat fall back from >600-image rich_layout file_id to cached text_recognition file_id", async () => {
  const { api, files } = load();
  const paper = { ...item, id: 1, key: "SLEEPER", libraryID: 1 };
  const ref = await api.fileRefPath(paper.attachmentHash, "test");
  files.set(ref, JSON.stringify({ id: "file-api-rich-600", expires: Math.floor(Date.now() / 1000) + 3600 }));

  const calls = [];
  api.Zotero.HTTP.request = async (_, url, opts) => {
    if (url.endsWith("/files")) {
      const form = await opts.body.text();
      calls.push({ type: "files", form });
      assert.match(form, /name="purpose"\r\n\r\ntext_recognition/);
      return { response: { id: "file-api-text-ok", expires_at: Math.floor(Date.now() / 1000) + 3600 } };
    }
    const body = JSON.parse(opts.body);
    const fid = body.messages[1].content[0].file_id;
    calls.push({ type: "chat", fid });
    if (fid === "file-api-rich-600") {
      throw {
        status: 400,
        xmlhttp: {
          response: {
            error: { message: ".messages: Too many images: documents contain more than 600 images (request_id: req-1)" }
          }
        }
      };
    }
    assert.equal(fid, "file-api-text-ok");
    const content = body.messages[1].content.at(-1).text.includes("TRANSLATION_COMPLETE") ? "译文成功\n[TRANSLATION_COMPLETE]" : "概述成功";
    return { response: { choices: [{ finish_reason: "stop", message: { content } }] } };
  };

  const made = await api.generateOverview(paper, null, "test", () => {});
  assert.match(made.warning, /600 张.*纯文本/);
  assert.deepEqual(calls.map(c => c.type + ":" + (c.fid || "upload")), [
    "chat:file-api-rich-600",
    "files:upload",
    "chat:file-api-text-ok"
  ]);
  const stored = JSON.parse(files.get(ref));
  assert.equal(stored.id, "file-api-text-ok");
  assert.equal(stored.purpose, "text_recognition");

  // Subsequent translation reuses text_recognition file_id directly without 400 or extra upload
  const dest = api.getCachePath(paper.attachmentHash);
  const tr = await api.translate(paper, dest, "test");
  assert.equal(tr.done, true);
  assert.equal(calls.length, 4);
  assert.equal(calls[3].fid, "file-api-text-ok");
});

test("invalid OCR with >600 image boxes uploads directly with text_recognition, and valid OCR >600 degrades to text-only", async () => {
  const { api, files } = load();
  const manyBoxes = JSON.stringify(Array.from({ length: 605 }, (_, i) => [0, 0, 10, (i % 900) + 10]));
  const truncated = {
    purpose: "rich_layout_recognition",
    page_count: 2,
    pages: [
      { index: 0, text: "Normal intro", finish_reason: "stop" },
      { index: 1, text: "<｜ref｜>image<｜/ref｜><｜box｜>" + manyBoxes.slice(0, -2), finish_reason: "length" }
    ]
  };
  api.sendPDF = async () => truncated;
  const uploads = [];
  api.Zotero.HTTP.request = async (_, url, opts) => {
    assert.ok(url.endsWith("/files"));
    uploads.push(await opts.body.text());
    return { response: { id: "file-api-direct-text", expires_at: Math.floor(Date.now() / 1000) + 3600 } };
  };
  const src = await api.prepareDocument(item, null, "test", null, () => {});
  assert.equal(uploads.length, 1);
  assert.match(uploads[0], /name="purpose"\r\n\r\ntext_recognition/);
  assert.equal(src[0].file_id, "file-api-direct-text");
  assert.match(src.warning, /600 张.*纯文本/);

  // Valid OCR with >600 boxes skips cropping and sends text only
  const validPages = Array.from({ length: 601 }, (_, index) => ({
    index,
    text: "Page " + index + "<｜ref｜>image<｜/ref｜><｜box｜>[[10,10,50,50]]<｜/box｜>",
    finish_reason: "stop"
  }));
  let cropped = 0;
  api.cropFigures = async () => { cropped++; return ["data:image/png;base64,aa"]; };
  const blocks = await api.documentContent(validPages, null);
  assert.equal(cropped, 0);
  assert.equal(blocks.length, 1);
  assert.match(blocks[0].text, /Page 0[\s\S]*Page 600/);
  assert.match(blocks.warning, /600 张.*仅发送文字/);
  void files;
});

test("error.log persists sanitized failures and automatic fallbacks with request_id and rolling size cap", async () => {
  const { api, files } = load();
  const paper = { ...item, id: 7, key: "LOGITEM", libraryID: 1, getField: name => (name === "title" ? "Sleeper Agents" : "") };
  const ref = await api.fileRefPath(paper.attachmentHash, "sk-live-secret-token");
  files.set(ref, JSON.stringify({ id: "file-api-rich-bad", expires: Math.floor(Date.now() / 1000) + 3600 }));

  api.Zotero.HTTP.request = async (_, url) => {
    if (url.endsWith("/files")) {
      return { response: { id: "file-api-text-good", expires_at: Math.floor(Date.now() / 1000) + 3600 } };
    }
    if (!files.get(ref).includes("text_recognition")) {
      throw {
        status: 400,
        xmlhttp: {
          response: {
            error: {
              code: "invalid_request_error",
              message: ".messages: Too many images: documents contain more than 600 images for Bearer sk-live-secret-token (request_id: req-7788)"
            }
          }
        }
      };
    }
    throw {
      status: 500,
      xmlhttp: {
        responseText: JSON.stringify({
          error: { type: "server_error", message: "Upstream worker crashed sk-live-secret-token (request_id: req-9900)" }
        })
      }
    };
  };

  await assert.rejects(api.generateOverview(paper, null, "sk-live-secret-token", () => {}), /HTTP 500/);
  const logRaw = files.get(api.errorLogPath());
  assert.ok(logRaw);
  assert.doesNotMatch(logRaw, /sk-live-secret-token/);
  const rows = logRaw.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].level, "WARN");
  assert.equal(rows[0].stage, "overview");
  assert.equal(rows[0].item, "1-LOGITEM");
  assert.equal(rows[0].title, "Sleeper Agents");
  assert.equal(rows[0].status, 400);
  assert.equal(rows[0].requestId, "req-7788");
  assert.match(rows[0].detail, /Too many images.*Bearer \*\*\*/);
  assert.equal(rows[1].level, "ERROR");
  assert.equal(rows[1].stage, "overview");
  assert.equal(rows[1].status, 500);
  assert.equal(rows[1].requestId, "req-9900");
  assert.match(rows[1].detail, /Upstream worker crashed sk-\*\*\*/);

  // Verify rolling truncation keeps whole valid JSONL lines within MAX_ERROR_LOG_BYTES
  const pad = "长日志测试".repeat(40);
  const seeded = Array.from({ length: 950 }, (_, idx) => JSON.stringify({ seq: idx, msg: pad })).join("\n") + "\n";
  files.set(api.errorLogPath(), seeded);
  await api.logEvent("ERROR", "chat", paper, new Error("最后一条错误 sk-abc123"));
  const capped = files.get(api.errorLogPath());
  assert.ok(Buffer.byteLength(capped, "utf8") <= 256 * 1024);
  const kept = capped.trim().split("\n").map(line => JSON.parse(line));
  assert.ok(kept[0].seq > 0);
  assert.equal(kept.at(-1).stage, "chat");
  assert.match(kept.at(-1).message, /sk-\*\*\*/);
});
