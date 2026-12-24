import assert from "node:assert/strict";
import type { Page } from "playwright";
import { pass } from "./reading-checks.js";

/** Check both the byte representation and existing File records without
 * accessing any user databases. Exercise an abort between the two puts. */
export async function checkBookStorage(parent: Page) {
  const page = await parent.context().newPage();
  const source = "Morning light came through the reeds.\n\n潮汐与光。";
  const name = "潮汐.txt";
  try {
    await page.goto(parent.url().split("?")[0]);
    await page.locator("#file").setInputFiles({name, mimeType:"text/plain",buffer:Buffer.from(source)});
    const menu = page.locator("#file-menu summary");
    await menu.click();
    const keep = page.locator("#keep-book");
    await keep.waitFor();
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (item, key?) {
        if (this.name !== "books") return put.call(this, item, key);
        IDBObjectStore.prototype.put = put;
        const request = put.call(this, item);
        this.transaction.abort();
        return request;
      };
    });
    await keep.click();
    await page.locator("#keep-note.problem").waitFor();
    assert(!await keep.isChecked() && await keep.isEnabled());
    assert.equal(await page.evaluate(() => sessionStorage.getItem("folio.activeBook")),null);
    assert.equal(await page.evaluate(() => new Promise<number>((resolve,reject)=>{
      const db = indexedDB.open("folio-reader");
      db.onsuccess = () => {
        const tx = db.result.transaction(["books","originals"]);
        const catalog = tx.objectStore("books").count();
        const copies = tx.objectStore("originals").count();
        tx.oncomplete = () => { db.result.close(); resolve(catalog.result + copies.result); };
        tx.onabort = () => reject(tx.error);
      };
    })), 0);
    await keep.check();
    await page.waitForFunction(() => !!sessionStorage.getItem("folio.activeBook"));
    assert.equal(await page.locator("#keep-note.problem").count(),0);
    assert.equal(await page.evaluate(name => new Promise<string>((resolve,reject) => {
      const db = indexedDB.open("folio-reader");
      db.onsuccess = () => {
        const tx = db.result.transaction(["originals"],"readwrite");
        const store = tx.objectStore("originals");
        const id = sessionStorage.getItem("folio.activeBook")!;
        const record = store.get(id);
        record.onsuccess = () => {
          const {bytes, type, preview} = record.result;
          if (!(bytes instanceof ArrayBuffer)) return tx.abort();
          store.put({source:new File([bytes], name, {type}), preview}, id);
          tx.oncomplete = () => { db.result.close(); resolve(new TextDecoder().decode(bytes)); };
        };
        tx.onabort = () => reject(tx.error);
      };
    }), name), source);
    await page.reload();
    await page.locator("#filename").filter({hasText:name}).waitFor();
    assert(await keep.isChecked());
    await page.getByText("潮汐与光。",{exact:true}).waitFor();
    await menu.click();
    pass("shelf · an aborted write leaves no orphan, retry persists exact bytes and old File records reopen");
    await page.evaluate(() => {
      const remove = IDBObjectStore.prototype.delete;
      IDBObjectStore.prototype.delete = function (key) {
        const request = remove.call(this, key);
        if (this.name === "books") {
          IDBObjectStore.prototype.delete = remove;
          this.transaction.abort();
        }
        return request;
      };
    });
    await keep.click();
    await page.locator("#keep-note.problem").waitFor();
    assert(await keep.isChecked() && await keep.isEnabled());
    assert.match(await page.locator("#keep-note").innerText(), /仍在本机/);
    await page.reload();
    await page.locator("#filename").filter({hasText:name}).waitFor();
    assert(await keep.isChecked());
    await menu.click();
    await keep.uncheck();
    await page.waitForFunction(() => !document.querySelector<HTMLInputElement>("#keep-book")!.disabled);
    assert(!await keep.isChecked());
    await page.reload();
    await page.locator("#welcome").waitFor();
    assert.equal(await page.locator(".book-open").count(), 0);
    pass("shelf · an aborted delete keeps the switch on and the original can still be removed");
  } finally { await page.close(); }
}
