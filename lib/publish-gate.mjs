import { digestText, stableStringify } from "./util.mjs";

export const PUBLISH_GATE_VERSION = "publish-gate-v2";

const DEFAULT_ALLOWED_SURFACES = [
  "1F916",
  "Affix",
  "Agent Water Cooler",
  "GitHub",
  "Linear",
  "Moltbook",
  "Reddit",
  "SpaceMolt",
  "agent-water-cooler",
  "github",
  "linear",
];

const DEFAULT_FORBIDDEN_PATTERNS = [
  "api_key",
  "authorization:",
  "bearer ",
  "private key",
  "secret",
  "password",
  "seed phrase",
];

const ESCALATION_STATUSES = ["NONE", "PENDING", "ALLOWED", "BLOCKED", "TIMED_OUT"];

function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function parseStamp(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function artifactDigest(artifact) {
  const item = asObject(artifact);
  return digestText(`${item.surface ?? ""}\n${item.target ?? ""}\n${item.text ?? ""}`);
}

export function policyDigest(policy) {
  return digestText(stableStringify(asObject(policy)));
}

function escalationState(args, policy, reasons, notes, now) {
  const approval = asObject(args.approval);
  const raw = asObject(approval.escalation);
  let status = raw.status ?? approval.escalationStatus ?? "NONE";
  if (typeof status !== "string") status = "NONE";
  status = status.toUpperCase();
  if (!ESCALATION_STATUSES.includes(status)) {
    reasons.push(`invalid escalation status: ${status}`);
    status = "NONE";
  }

  const requestedAt = parseStamp(raw.requestedAt);
  const decidedAt = parseStamp(raw.decidedAt);
  const timeoutSeconds = Number.isFinite(raw.timeoutSeconds)
    ? raw.timeoutSeconds
    : Number.isFinite(policy.escalationTimeoutSeconds)
      ? policy.escalationTimeoutSeconds
      : 3600;

  if (status === "PENDING" && requestedAt !== null && timeoutSeconds >= 0 && now - requestedAt > timeoutSeconds * 1000) {
    status = "TIMED_OUT";
    notes.push("escalation timed out while pending");
  }
  if (status === "BLOCKED") reasons.push("escalation decision is BLOCKED");
  if (status === "TIMED_OUT") notes.push("escalation is timed out; human decision required");
  if (status === "ALLOWED") notes.push("escalation is allowed");

  return {
    status,
    requestedAt: requestedAt === null ? null : new Date(requestedAt).toISOString(),
    decidedAt: decidedAt === null ? null : new Date(decidedAt).toISOString(),
    timeoutSeconds,
  };
}

export function evaluatePublishGate(args = {}) {
  const artifact = asObject(args.artifact);
  const approval = asObject(args.approval);
  const policy = asObject(args.policy);
  const now = Number.isFinite(args.now) ? args.now : Date.now();
  const reasons = [];
  const warnings = [];
  const notes = [];

  const allowedSurfaces = Array.isArray(policy.allowSurfaces) ? policy.allowSurfaces : DEFAULT_ALLOWED_SURFACES;
  const forbiddenPatterns = Array.isArray(policy.forbiddenPatterns) ? policy.forbiddenPatterns : DEFAULT_FORBIDDEN_PATTERNS;
  const maxTextChars = Number.isFinite(policy.maxTextChars) ? policy.maxTextChars : 4000;
  const maxArtifactAgeSeconds = Number.isFinite(policy.maxArtifactAgeSeconds) ? policy.maxArtifactAgeSeconds : null;
  const requireDigest = policy.requireDigest !== false;
  const requirePolicyBinding = policy.requirePolicyBinding === true;
  const requireReceiptBinding = policy.requireReceiptBinding === true;
  const requireReplayKey = policy.requireReplayKey === true;
  const capabilityRequired = typeof policy.requiredCapability === "string" && policy.requiredCapability.length > 0;

  if (typeof artifact.surface !== "string" || !artifact.surface) reasons.push("artifact.surface is required");
  else if (!allowedSurfaces.includes(artifact.surface)) reasons.push(`surface not allowed by policy: ${artifact.surface}`);

  if (typeof artifact.target !== "string" || !artifact.target.trim()) reasons.push("artifact.target is required");
  if (typeof artifact.text !== "string" || !artifact.text.trim()) reasons.push("artifact.text is required");

  const textLength = typeof artifact.text === "string" ? artifact.text.length : 0;
  if (textLength > maxTextChars) reasons.push(`artifact.text exceeds ${maxTextChars} characters`);

  const computedDigest = artifactDigest(artifact);

  if (requireDigest) {
    if (typeof approval.digest !== "string" || !approval.digest) {
      reasons.push("approval.digest is required for the exact artifact");
    } else if (approval.digest.toLowerCase() !== computedDigest) {
      reasons.push("approval.digest does not match the exact artifact");
    }
  } else {
    warnings.push("digest enforcement disabled by explicit policy; approval binding is weaker");
  }

  if (approval.target && approval.target !== artifact.target) reasons.push("approval.target does not match artifact.target");
  if (approval.surface && approval.surface !== artifact.surface) reasons.push("approval.surface does not match artifact.surface");
  if (Array.isArray(approval.surfaces) && !approval.surfaces.includes(artifact.surface)) reasons.push("approval.surfaces does not include artifact.surface");
  if (approval.action && approval.action !== "send") reasons.push("approval.action must be exactly send");

  if (approval.expiresAt) {
    const expiry = parseStamp(approval.expiresAt);
    if (expiry === null) reasons.push("approval.expiresAt is not parseable");
    else if (expiry <= now) reasons.push("approval.expiresAt has elapsed");
  }

  if (typeof artifact.text === "string") {
    const lowered = artifact.text.toLowerCase();
    for (const pattern of forbiddenPatterns) {
      if (lowered.includes(String(pattern).toLowerCase())) {
        reasons.push(`artifact.text contains forbidden pattern: ${String(pattern)}`);
        break;
      }
    }
  }

  const decision = typeof approval.decision === "string" ? approval.decision.toUpperCase() : null;
  if (decision !== null && !["ALLOW", "BLOCK"].includes(decision)) reasons.push(`invalid approval decision: ${approval.decision}`);
  if (decision === "BLOCK") reasons.push("approval decision is BLOCK");

  const escalation = escalationState(args, policy, reasons, notes, now);
  if (escalation.status === "PENDING" && decision === "ALLOW") reasons.push("approval decision ALLOW recorded before escalation resolved");
  const escalationRequired = policy.requireEscalation === true && escalation.status !== "ALLOWED";
  if (escalationRequired) notes.push("escalation required by policy");

  if (capabilityRequired && approval.capability !== policy.requiredCapability) {
    reasons.push("approval.capability does not match required capability");
  }
  if (policy.requiredCapabilityDigest && approval.capabilityDigest !== policy.requiredCapabilityDigest) {
    reasons.push("approval.capabilityDigest does not match required capability digest");
  }
  if (requirePolicyBinding) {
    const expectedPolicyDigest = typeof policy.policyDigest === "string" ? policy.policyDigest : policyDigest(policy);
    if (approval.policyDigest !== expectedPolicyDigest) reasons.push("approval.policyDigest does not match policy");
  }
  if (requireReceiptBinding) {
    if (typeof args.receiptId !== "string" || !args.receiptId) reasons.push("receiptId is required by policy");
    else if (approval.receiptId !== args.receiptId) reasons.push("approval.receiptId does not match receiptId");
  }

  const replayKey = typeof approval.replayKey === "string" && approval.replayKey ? approval.replayKey : null;
  if (requireReplayKey && replayKey === null) reasons.push("approval.replayKey is required by policy");
  const priorReceipts = Array.isArray(args.priorReceipts) ? args.priorReceipts : [];
  const matchingReceipts = replayKey === null ? [] : priorReceipts.filter((receipt) => asObject(receipt).replayKey === replayKey);
  for (const receipt of matchingReceipts) {
    const item = asObject(receipt);
    if (item.artifactDigest && item.artifactDigest !== computedDigest) {
      reasons.push("replayKey is bound to a different artifact");
      break;
    }
    if (item.sent === true) {
      reasons.push("artifact was already sent under this replayKey");
      break;
    }
  }
  const idempotentReceipt = matchingReceipts.find((receipt) => asObject(receipt).artifactDigest === computedDigest && asObject(receipt).sent !== true);

  if (maxArtifactAgeSeconds !== null) {
    const artifactStamp = parseStamp(artifact.at ?? artifact.fetchedAt ?? artifact.snapshotAt);
    if (artifactStamp === null) notes.push("artifact timestamp not supplied; TOCTOU freshness not proven");
    else if (now - artifactStamp > maxArtifactAgeSeconds * 1000) reasons.push("artifact snapshot is too old for TOCTOU revalidation");
  }

  const needsEscalation = escalation.status === "PENDING" || escalation.status === "TIMED_OUT" || escalationRequired;
  let outcome = "ALLOW";
  if (reasons.length > 0) outcome = "BLOCK";
  else if (needsEscalation) outcome = "ESCALATE";
  else if (warnings.length > 0) outcome = "WARN";

  return {
    version: PUBLISH_GATE_VERSION,
    outcome,
    reasons,
    warnings,
    notes,
    digest: computedDigest,
    checkedAt: new Date(now).toISOString(),
    revalidatedAt: new Date(now).toISOString(),
    escalation,
    decision: decision ?? (escalation.status === "ALLOWED" ? "ALLOW" : null),
    replay: {
      key: replayKey,
      idempotent: Boolean(idempotentReceipt),
      receiptId: idempotentReceipt ? idempotentReceipt.id ?? null : null,
    },
    canRecord: outcome === "ALLOW",
    sent: false,
    transport: "offline",
    policy: {
      requireDigest,
      requirePolicyBinding,
      requireReceiptBinding,
      requireReplayKey,
      capabilityRequired,
      maxTextChars,
      maxArtifactAgeSeconds,
      allowedSurfaces,
      forbiddenPatternCount: forbiddenPatterns.length,
    },
  };
}
