/* ============================= TOAST ============================= */

function renderToast(){
  let el = document.getElementById("toast");
  if(!state.toast){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "toast"; el.className = "toast"; document.body.appendChild(el); }
  el.textContent = state.toast;
}

function escapeAttr(s){
  return String(s==null?"":s).replace(/&/g,"&amp;").replace(/"/g,"&quot;").replace(/</g,"&lt;");
}
