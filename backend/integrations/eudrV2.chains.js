const crypto = require("node:crypto");
const { userHasPermission } = require("../services/permission.service");
const { getUserBrandScope } = require("../services/userDataAccess.service");
const { config, digest, scopeToken } = require("./eudrV2.auth");
const { key } = require("./eudrV2.source");

async function getContainerChainLinks(containers, user) {
  const links = new Map();
  const containerKeys = [...new Set(containers.map(key))].filter((value) => /^c_[A-Za-z0-9_-]{1,110}$/.test(value));
  if (!containerKeys.length) return { links, unavailable: false };

  try {
    if (!await userHasPermission(user, "eudr", "view")) return { links, unavailable: false };
    const { secret, publicUrl } = config();
    const url = new URL("api/oms/container-chains", publicUrl);
    const actor = String(user._id);
    const scope = scopeToken(actor, getUserBrandScope(user));
    const signal = AbortSignal.timeout(4000);

    for (let offset = 0; offset < containerKeys.length; offset += 500) {
      const batch = containerKeys.slice(offset, offset + 500);
      const body = JSON.stringify({ containerKeys: batch, scope });
      const timestamp = String(Date.now());
      const nonce = crypto.randomBytes(16).toString("hex");
      const signature = crypto.createHmac("sha256", secret)
        .update(["oms-to-eudr", "POST", url.pathname, timestamp, nonce, actor, digest(body)].join("\n"))
        .digest("hex");
      const response = await fetch(url, {
        method: "POST",
        body,
        headers: {
          "Content-Type": "application/json",
          "X-EUDR-Actor": actor,
          "X-EUDR-Timestamp": timestamp,
          "X-EUDR-Nonce": nonce,
          "X-EUDR-Signature": signature,
        },
        redirect: "error",
        signal,
      });
      if (!response.ok) throw new Error("EUDR chain lookup failed");
      const { chains } = await response.json();
      const batchKeys = new Set(batch);
      if (!Array.isArray(chains) || chains.length > batch.length) throw new Error("Invalid EUDR chain lookup response");
      for (const chain of chains) {
        if (!batchKeys.delete(chain?.containerKey)) throw new Error("Invalid EUDR container key");
        if (chain.chainId === null) {
          links.set(chain.containerKey, { container_key: chain.containerKey, ...(chain.status === "linked" ? { status: "linked" } : {}) });
        } else {
          if (typeof chain.chainId !== "string" || !/^[a-f0-9]{24}$/.test(chain.chainId)) {
            throw new Error("Invalid EUDR chain ID");
          }
          links.set(chain.containerKey, { chain_id: chain.chainId });
        }
      }
    }
    return { links, unavailable: false };
  } catch {
    return { links, unavailable: true };
  }
}

module.exports = { getContainerChainLinks };
