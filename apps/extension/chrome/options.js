const $ = (id) => document.getElementById(id);
async function load() {
  const s = await chrome.storage.local.get({ port: "47831", token: "", enabled: true });
  $("port").value = s.port;
  $("token").value = s.token;
  $("enabled").checked = s.enabled;
  refresh();
}
async function refresh() {
  const r = await chrome.runtime.sendMessage({ type: "status" }).catch(() => null);
  $("status").textContent = r?.connected ? "Connected to SMP" : "Not connected" + (r?.error ? ` (${r.error})` : "");
}
$("save").onclick = async () => {
  await chrome.storage.local.set({
    port: $("port").value.trim() || "47831",
    token: $("token").value.trim(),
    enabled: $("enabled").checked,
  });
  await chrome.runtime.sendMessage({ type: "reconnect" }).catch(() => null);
  setTimeout(refresh, 800);
};
load();
setInterval(refresh, 2000);
