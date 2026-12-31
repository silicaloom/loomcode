// Basic secret-scan rules ported from the gitleaks default configuration
// (MIT License, Copyright (c) 2019 Zachary Rice; see THIRD_PARTY_NOTICES.md).
// This is a pinned snapshot of a curated subset of anchored-token rules,
// converted from Go RE2 syntax to JavaScript regular expressions and trimmed
// for a basic pre-push gate. Refresh deliberately by editing this file; see
// docs/design/push.md.

export interface RuleRegex {
  source: string;
  flags: string;
}

export interface SecretRule {
  id: string;
  source: string;
  flags: string;
  keywords: string[];
  entropy?: number;
  path?: RuleRegex;
  allowRegexes?: RuleRegex[];
  allowPaths?: RuleRegex[];
}

export const SECRET_RULES: readonly SecretRule[] = [
  {
    id: "private-key",
    source: "-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----",
    flags: "i",
    keywords: ["-----begin"],
  },
  {
    id: "aws-access-token",
    source: "\\b((?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16})\\b",
    flags: "",
    keywords: ["a3t", "akia", "asia", "abia", "acca"],
    entropy: 3,
    allowRegexes: [{ source: ".+EXAMPLE$", flags: "" }],
  },
  {
    id: "gcp-api-key",
    source: "\\b(AIza[\\w-]{35})(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "",
    keywords: ["aiza"],
    entropy: 4,
    allowRegexes: [
      { source: "AIzaSyabcdefghijklmnopqrstuvwxyz1234567", flags: "" },
      { source: "AIzaSyAnLA7NfeLquW1tJFpx_eQCxoX-oo6YyIs", flags: "" },
      { source: "AIzaSyCkEhVjf3pduRDt6d1yKOMitrUEke8agEM", flags: "" },
      { source: "AIzaSyDMAScliyLx7F0NPDEJi1QmyCgHIAODrlU", flags: "" },
      { source: "AIzaSyD3asb-2pEZVqMkmL6M9N6nHZRR_znhrh0", flags: "" },
      { source: "AIzayDNSXIbFmlXbIE6mCzDLQAqITYefhixbX4A", flags: "" },
      { source: "AIzaSyAdOS2zB6NCsk1pCdZ4-P6GBdi_UUPwX7c", flags: "" },
      { source: "AIzaSyASWm6HmTMdYWpgMnjRBjxcQ9CKctWmLd4", flags: "" },
      { source: "AIzaSyANUvH9H9BsUccjsu2pCmEkOPjjaXeDQgY", flags: "" },
      { source: "AIzaSyA5_iVawFQ8ABuTZNUdcwERLJv_a_p4wtM", flags: "" },
      { source: "AIzaSyA4UrcGxgwQFTfaI3no3t7Lt1sjmdnP5sQ", flags: "" },
      { source: "AIzaSyDSb51JiIcB6OJpwwMicseKRhhrOq1cS7g", flags: "" },
      { source: "AIzaSyBF2RrAIm4a0mO64EShQfqfd2AFnzAvvuU", flags: "" },
      { source: "AIzaSyBcE-OOIbhjyR83gm4r2MFCu4MJmprNXsw", flags: "" },
      { source: "AIzaSyB8qGxt4ec15vitgn44duC5ucxaOi4FmqE", flags: "" },
      { source: "AIzaSyA8vmApnrHNFE0bApF4hoZ11srVL_n0nvY", flags: "" },
    ],
  },
  {
    id: "azure-ad-client-secret",
    source:
      "(?:^|[\\\\'\"\\x60\\s>=:(,)])([a-zA-Z0-9_~.]{3}\\dQ~[a-zA-Z0-9_~.-]{31,34})(?:$|[\\\\'\"\\x60\\s<),])",
    flags: "",
    keywords: ["q~"],
    entropy: 3,
  },
  {
    id: "github-pat",
    source: "ghp_[0-9a-zA-Z]{36}",
    flags: "",
    keywords: ["ghp_"],
    entropy: 3,
    allowPaths: [{ source: "(?:^|/)@octokit/auth-token/README\\.md$", flags: "" }],
  },
  {
    id: "github-fine-grained-pat",
    source: "github_pat_\\w{82}",
    flags: "",
    keywords: ["github_pat_"],
    entropy: 3,
  },
  {
    id: "github-oauth",
    source: "gho_[0-9a-zA-Z]{36}",
    flags: "",
    keywords: ["gho_"],
    entropy: 3,
  },
  {
    id: "github-app-token",
    source: "(?:ghu|ghs)_[0-9a-zA-Z]{36}",
    flags: "",
    keywords: ["ghu_", "ghs_"],
    entropy: 3,
    allowPaths: [{ source: "(?:^|/)@octokit/auth-token/README\\.md$", flags: "" }],
  },
  {
    id: "github-refresh-token",
    source: "ghr_[0-9a-zA-Z]{36}",
    flags: "",
    keywords: ["ghr_"],
    entropy: 3,
  },
  {
    id: "gitlab-pat",
    source: "glpat-[\\w-]{20}",
    flags: "",
    keywords: ["glpat-"],
    entropy: 3,
  },
  {
    id: "gitlab-pat-routable",
    source: "\\bglpat-[0-9a-zA-Z_-]{27,300}\\.[0-9a-z]{2}[0-9a-z]{7}\\b",
    flags: "",
    keywords: ["glpat-"],
    entropy: 4,
  },
  {
    id: "gitlab-deploy-token",
    source: "gldt-[0-9a-zA-Z_\\-]{20}",
    flags: "",
    keywords: ["gldt-"],
    entropy: 3,
  },
  {
    id: "gitlab-runner-authentication-token",
    source: "glrt-[0-9a-zA-Z_\\-]{20}",
    flags: "",
    keywords: ["glrt-"],
    entropy: 3,
  },
  {
    id: "gitlab-rrt",
    source: "GR1348941[\\w-]{20}",
    flags: "",
    keywords: ["gr1348941"],
    entropy: 3,
  },
  {
    id: "gitlab-ptt",
    source: "glptt-[0-9a-f]{40}",
    flags: "",
    keywords: ["glptt-"],
    entropy: 3,
  },
  {
    id: "slack-bot-token",
    source: "xoxb-[0-9]{10,13}-[0-9]{10,13}[a-zA-Z0-9-]*",
    flags: "",
    keywords: ["xoxb"],
    entropy: 3,
  },
  {
    id: "slack-app-token",
    source: "xapp-\\d-[A-Z0-9]+-\\d+-[a-z0-9]+",
    flags: "i",
    keywords: ["xapp"],
    entropy: 2,
  },
  {
    id: "slack-user-token",
    source: "xox[pe](?:-[0-9]{10,13}){3}-[a-zA-Z0-9-]{28,34}",
    flags: "",
    keywords: ["xoxp-", "xoxe-"],
    entropy: 2,
  },
  {
    id: "slack-webhook-url",
    source: "(?:https?://)?hooks.slack.com/(?:services|workflows|triggers)/[A-Za-z0-9+/]{43,56}",
    flags: "",
    keywords: ["hooks.slack.com"],
  },
  {
    id: "slack-legacy-bot-token",
    source: "xoxb-[0-9]{8,14}-[a-zA-Z0-9]{18,26}",
    flags: "",
    keywords: ["xoxb"],
    entropy: 2,
  },
  {
    id: "slack-legacy-token",
    source: "xox[os]-\\d+-\\d+-\\d+-[a-fA-F\\d]+",
    flags: "",
    keywords: ["xoxo", "xoxs"],
    entropy: 2,
  },
  {
    id: "slack-legacy-workspace-token",
    source: "xox[ar]-(?:\\d-)?[0-9a-zA-Z]{8,48}",
    flags: "",
    keywords: ["xoxa", "xoxr"],
    entropy: 2,
  },
  {
    id: "stripe-access-token",
    source: "\\b((?:sk|rk)_(?:test|live|prod)_[a-zA-Z0-9]{10,99})(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "",
    keywords: ["sk_test", "sk_live", "sk_prod", "rk_test", "rk_live", "rk_prod"],
    entropy: 2,
  },
  {
    id: "npm-access-token",
    source: "\\b(npm_[a-z0-9]{36})(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "i",
    keywords: ["npm_"],
    entropy: 2,
  },
  {
    id: "pypi-upload-token",
    source: "pypi-AgEIcHlwaS5vcmc[\\w-]{50,1000}",
    flags: "",
    keywords: ["pypi-ageichlwas5vcmc"],
    entropy: 3,
  },
  {
    id: "rubygems-api-token",
    source: "\\b(rubygems_[a-f0-9]{48})(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "",
    keywords: ["rubygems_"],
    entropy: 2,
  },
  {
    id: "anthropic-api-key",
    source: "\\b(sk-ant-api03-[a-zA-Z0-9_\\-]{93}AA)(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "",
    keywords: ["sk-ant-api03"],
  },
  {
    id: "anthropic-admin-api-key",
    source: "\\b(sk-ant-admin01-[a-zA-Z0-9_\\-]{93}AA)(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "",
    keywords: ["sk-ant-admin01"],
  },
  {
    id: "openai-api-key",
    source:
      "\\b(sk-(?:proj|svcacct|admin)-(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})T3BlbkFJ(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})\\b|sk-[a-zA-Z0-9]{20}T3BlbkFJ[a-zA-Z0-9]{20})(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "",
    keywords: ["t3blbkfj"],
    entropy: 3,
  },
  {
    id: "huggingface-access-token",
    source: "\\b(hf_(?i:[a-z]{34}))(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "",
    keywords: ["hf_"],
    entropy: 2,
  },
  {
    id: "huggingface-organization-api-token",
    source: "\\b(api_org_(?i:[a-z]{34}))(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "",
    keywords: ["api_org_"],
    entropy: 2,
  },
  {
    id: "sendgrid-api-token",
    source: "\\b(SG\\.(?i:[a-z0-9=_\\-\\.]{66}))(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "",
    keywords: ["sg."],
    entropy: 2,
  },
  {
    id: "twilio-api-key",
    source: "SK[0-9a-fA-F]{32}",
    flags: "",
    keywords: ["sk"],
    entropy: 3,
  },
  {
    id: "square-access-token",
    source: "\\b((?:EAAA|sq0atp-)[\\w-]{22,60})(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "",
    keywords: ["sq0atp-", "eaaa"],
    entropy: 2,
  },
  {
    id: "shopify-access-token",
    source: "shpat_[a-fA-F0-9]{32}",
    flags: "",
    keywords: ["shpat_"],
    entropy: 2,
  },
  {
    id: "shopify-shared-secret",
    source: "shpss_[a-fA-F0-9]{32}",
    flags: "",
    keywords: ["shpss_"],
    entropy: 2,
  },
  {
    id: "vault-batch-token",
    source: "\\b(hvb\\.[\\w-]{138,300})(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "",
    keywords: ["hvb."],
    entropy: 4,
  },
  {
    id: "vault-service-token",
    source: "\\b((?:hvs\\.[\\w-]{90,120}|s\\.(?i:[a-z0-9]{24})))(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "",
    keywords: ["hvs.", "s."],
    entropy: 3.5,
  },
  {
    id: "hashicorp-tf-api-token",
    source: "[a-z0-9]{14}\\.(?-i:atlasv1)\\.[a-z0-9\\-_=]{60,70}",
    flags: "i",
    keywords: ["atlasv1"],
    entropy: 3.5,
  },
  {
    id: "digitalocean-access-token",
    source: "\\b(doo_v1_[a-f0-9]{64})(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "",
    keywords: ["doo_v1_"],
    entropy: 3,
  },
  {
    id: "digitalocean-pat",
    source: "\\b(dop_v1_[a-f0-9]{64})(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "",
    keywords: ["dop_v1_"],
    entropy: 3,
  },
  {
    id: "digitalocean-refresh-token",
    source: "\\b(dor_v1_[a-f0-9]{64})(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "i",
    keywords: ["dor_v1_"],
  },
  {
    id: "linear-api-key",
    source: "lin_api_(?i:[a-z0-9]{40})",
    flags: "",
    keywords: ["lin_api_"],
    entropy: 2,
  },
  {
    id: "notion-api-token",
    source: "\\b(ntn_[0-9]{11}[A-Za-z0-9]{32}[A-Za-z0-9]{3})(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "",
    keywords: ["ntn_"],
    entropy: 4,
  },
  {
    id: "perplexity-api-key",
    source: "\\b(pplx-[a-zA-Z0-9]{48})(?:[\\x60'\"\\s;]|\\\\[nr]|$|\\b)",
    flags: "",
    keywords: ["pplx-"],
    entropy: 4,
  },
  {
    id: "postman-api-token",
    source: "\\b(PMAK-[a-f0-9]{24}\\-[a-f0-9]{34})(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "i",
    keywords: ["pmak-"],
    entropy: 3,
  },
  {
    id: "databricks-api-token",
    source: "\\b(dapi[a-f0-9]{32}(?:-\\d)?)(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "",
    keywords: ["dapi"],
    entropy: 3,
  },
  {
    id: "dynatrace-api-token",
    source: "dt0c01\\.(?i:[a-z0-9]{24})\\.[a-z0-9]{64}",
    flags: "",
    keywords: ["dt0c01."],
    entropy: 4,
  },
  {
    id: "doppler-api-token",
    source: "dp\\.pt\\.(?i:[a-z0-9]{43})",
    flags: "",
    keywords: ["dp.pt."],
    entropy: 2,
  },
  {
    id: "pulumi-api-token",
    source: "\\b(pul-[a-f0-9]{40})(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "",
    keywords: ["pul-"],
    entropy: 2,
  },
  {
    id: "jwt",
    source:
      "\\b(ey[a-zA-Z0-9]{17,}\\.ey[a-zA-Z0-9\\/\\\\_-]{17,}\\.(?:[a-zA-Z0-9\\/\\\\_-]{10,}={0,2})?)(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "",
    keywords: ["ey"],
    entropy: 3,
  },
  {
    id: "nuget-config-password",
    source: '<add key=\\"(?:(?:ClearText)?Password)\\"\\s*value=\\"(.{8,})\\"\\s*/>',
    flags: "i",
    keywords: ["<add key="],
    entropy: 1,
    path: { source: "nuget\\.config$", flags: "i" },
    allowRegexes: [
      { source: "33f!!lloppa", flags: "" },
      { source: "hal\\+9ooo_da!sY", flags: "" },
      { source: "^\\%\\S.*\\%$", flags: "" },
    ],
  },
  {
    id: "grafana-api-key",
    source: "\\b(eyJrIjoi[A-Za-z0-9]{70,400}={0,3})(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "i",
    keywords: ["eyjrijoi"],
    entropy: 3,
  },
  {
    id: "grafana-cloud-api-token",
    source: "\\b(glc_[A-Za-z0-9+/]{32,400}={0,3})(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "i",
    keywords: ["glc_"],
    entropy: 3,
  },
  {
    id: "grafana-service-account-token",
    source: "\\b(glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8})(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "i",
    keywords: ["glsa_"],
    entropy: 3,
  },
  {
    id: "sentry-user-token",
    source: "\\b(sntryu_[a-f0-9]{64})(?:[\\x60'\"\\s;]|\\\\[nr]|$)",
    flags: "",
    keywords: ["sntryu_"],
    entropy: 3.5,
  },
];

export const GLOBAL_ALLOW_PATHS: readonly RuleRegex[] = [
  { source: "(?:^|/)gitleaks\\.toml$", flags: "" },
  { source: "\\.(?:bmp|gif|jpe?g|png|svg|tiff?)$", flags: "i" },
  { source: "\\.(?:eot|[ot]tf|woff2?)$", flags: "i" },
  {
    source: "\\.(?:docx?|xlsx?|pdf|bin|socket|vsidx|v2|suo|wsuo|dll|pdb|exe|gltf)$",
    flags: "i",
  },
  { source: "(?:^|/)go\\.(?:mod|sum|work(?:\\.sum)?)$", flags: "" },
  { source: "(?:^|/)vendor/modules\\.txt$", flags: "" },
  {
    source:
      "(?:^|/)vendor/(?:github\\.com|golang\\.org/x|google\\.golang\\.org|gopkg\\.in|istio\\.io|k8s\\.io|sigs\\.k8s\\.io)(?:/.*)?$",
    flags: "",
  },
  { source: "(?:^|/)gradlew(?:\\.bat)?$", flags: "" },
  { source: "(?:^|/)gradle\\.lockfile$", flags: "" },
  { source: "(?:^|/)mvnw(?:\\.cmd)?$", flags: "" },
  { source: "(?:^|/)\\.mvn/wrapper/MavenWrapperDownloader\\.java$", flags: "" },
  { source: "(?:^|/)node_modules(?:/.*)?$", flags: "" },
  {
    source:
      "(?:^|/)(?:deno\\.lock|npm-shrinkwrap\\.json|package-lock\\.json|pnpm-lock\\.yaml|yarn\\.lock)$",
    flags: "",
  },
  { source: "(?:^|/)bower_components(?:/.*)?$", flags: "" },
  {
    source:
      "(?:^|/)(?:angular|bootstrap|jquery(?:-?ui)?|plotly|swagger-?ui)[a-zA-Z0-9.-]*(?:\\.min)?\\.js(?:\\.map)?$",
    flags: "",
  },
  { source: "(?:^|/)javascript\\.json$", flags: "" },
  { source: "(?:^|/)(?:Pipfile|poetry)\\.lock$", flags: "" },
  { source: "(?:^|/)(?:v?env|virtualenv)/lib(?:64)?(?:/.*)?$", flags: "i" },
  {
    source:
      "(?:^|/)(?:lib(?:64)?/python[23](?:\\.\\d{1,2})+|python/[23](?:\\.\\d{1,2})+/lib(?:64)?)(?:/.*)?$",
    flags: "i",
  },
  { source: "(?:^|/)[a-z0-9_.]+-[0-9.]+\\.dist-info(?:/.+)?$", flags: "i" },
  { source: "(?:^|/)vendor/(?:bundle|ruby)(?:/.*?)?$", flags: "" },
  { source: "\\.gem$", flags: "" },
  { source: "(?:^|/)verification-metadata\\.xml$", flags: "" },
  { source: "(?:^|/)Database\\.refactorlog$", flags: "" },
  { source: "(?:^|/)\\.git$", flags: "" },
];

export const GLOBAL_ALLOW_REGEXES: readonly RuleRegex[] = [
  { source: "^(?:true|false|null)$", flags: "i" },
  {
    source:
      "^(?i:a+|b+|c+|d+|e+|f+|g+|h+|i+|j+|k+|l+|m+|n+|o+|p+|q+|r+|s+|t+|u+|v+|w+|x+|y+|z+|\\*+|\\.+)$",
    flags: "",
  },
  { source: "^\\$(?:\\d+|{\\d+})$", flags: "" },
  { source: "^\\$(?:[A-Z_]+|[a-z_]+)$", flags: "" },
  { source: "^\\${(?:[A-Z_]+|[a-z_]+)}$", flags: "" },
  { source: "^\\{\\{[ \\t]*[\\w ().|]+[ \\t]*}}$", flags: "" },
  {
    source:
      "^\\$\\{\\{[ \\t]*(?:(?:env|github|secrets|vars)(?:\\.[A-Za-z]\\w+)+[\\w \"'&./=|]*)[ \\t]*}}$",
    flags: "",
  },
  { source: "^%(?:[A-Z_]+|[a-z_]+)%$", flags: "" },
  { source: "^%[+\\-# 0]?[bcdeEfFgGoOpqstTUvxX]$", flags: "" },
  { source: "^\\{\\d{0,2}}$", flags: "" },
  { source: "^@(?:[A-Z_]+|[a-z_]+)@$", flags: "" },
  { source: "^/Users/[a-z0-9]+/[\\w .-/]+$", flags: "i" },
  { source: "^/(?:bin|etc|home|opt|tmp|usr|var)/[\\w ./-]+$", flags: "" },
];
