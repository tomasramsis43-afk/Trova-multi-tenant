# ZAP JSON report -> SARIF 2.1.0, one result per alert type.
# Code scanning only accepts repository paths, so every result points at the file
# that sets the site's headers; the real URLs are in the message.
def plain: gsub("</p>"; "\n") | gsub("<[^>]*>"; "") | gsub("\n+$"; "");
def level: {"3": "error", "2": "warning"}[.] // "note";
def severity: {"3": "8.0", "2": "5.0", "1": "3.0"}[.] // "0.1";

[.site[]?.alerts[]?] | group_by(.pluginid) | {
  "$schema": "https://json.schemastore.org/sarif-2.1.0.json",
  version: "2.1.0",
  runs: [{
    automationDetails: {id: "zap/"},
    tool: {driver: {
      name: "OWASP ZAP",
      rules: map(.[0] | {
        id: "zap-\(.pluginid)",
        shortDescription: {text: .name},
        fullDescription: {text: (.desc // "" | plain | .[0:1000])},
        help: {text: (.solution // "" | plain)},
        properties: {tags: ["security"], "security-severity": (.riskcode | severity)}
      })
    }},
    results: map({
      ruleId: "zap-\(.[0].pluginid)",
      level: (.[0].riskcode | level),
      message: {text: ([.[0].name] + ([.[].instances[]? | "\(.method) \(.uri) \(.param // "")"] | unique | .[0:20]) | join("\n"))},
      locations: [{physicalLocation: {
        artifactLocation: {uri: "apps/web/next.config.ts"},
        region: {startLine: 1}
      }}],
      partialFingerprints: {primaryLocationLineHash: "zap-\(.[0].pluginid)"}
    })
  }]
}
