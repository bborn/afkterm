// Claude's input box treats an Enter that arrives in the same read as a paste as part
// of the paste: the text lands in the box and is never sent. How the bytes get
// chunked is up to the terminal, so it happened now and then, and on the phone it
// looked like "I talked and nothing happened". The Enter goes on its own, after a
// moment for the paste to be taken in.
export const PASTE_SETTLE=150;

export async function pasteAndSubmit(paste:()=>Promise<unknown>,submit:()=>Promise<unknown>,settle=PASTE_SETTLE) {
  await paste();
  await new Promise(resolve=>setTimeout(resolve,settle));
  await submit();
}

export const bracketed=(text:string)=>`\x1b[200~${text}\x1b[201~`;
