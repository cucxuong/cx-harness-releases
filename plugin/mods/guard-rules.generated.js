export const GUARD_RULES = [
  {
    "id": "spend.terraform",
    "category": "spend",
    "why": "infrastructure apply/destroy",
    "re": "^(?:terraform|tofu|terragrunt)\\b.*\\s(?:apply|destroy)\\b",
    "flags": "i"
  },
  {
    "id": "spend.pulumi",
    "category": "spend",
    "why": "infrastructure update",
    "re": "^pulumi\\b.*\\s(?:up|update|destroy)\\b",
    "flags": "i"
  },
  {
    "id": "spend.iacDeploy",
    "category": "spend",
    "why": "infrastructure deploy",
    "re": "^(?:cdk|sam|serverless|sls)\\b.*\\sdeploy\\b",
    "flags": "i"
  },
  {
    "id": "spend.aws",
    "category": "spend",
    "why": "AWS call that creates or starts resources",
    "re": "^aws\\s.*\\s(?:(?:create|run|purchase|allocate|request|start|register|copy)-[\\w-]+|deploy)\\b",
    "flags": "i"
  },
  {
    "id": "spend.azure",
    "category": "spend",
    "why": "Azure call that creates or deploys resources",
    "re": "^az\\s.*\\s(?:create|deploy|up|start)\\b",
    "flags": "i"
  },
  {
    "id": "spend.gcloud",
    "category": "spend",
    "why": "Google Cloud call that creates or deploys resources",
    "re": "^(?:gcloud\\s.*\\s(?:create|deploy|submit)\\b|gsutil\\s+mb\\b)",
    "flags": "i"
  },
  {
    "id": "spend.deploy",
    "category": "spend",
    "why": "deploy",
    "re": "^(?:(?:vercel|netlify)\\b.*\\s--prod\\b|(?:fly|flyctl|firebase)\\s+deploy\\b|wrangler\\s+(?:deploy|publish)\\b|heroku\\s+(?:create|addons:create|ps:scale)\\b|git\\s+push\\s+heroku\\b|(?:npm|pnpm|yarn|bun)\\s+(?:run\\s+)?deploy\\b|make\\s+(?:\\S+\\s+)*deploy\\b|(?:kubectl|helm)\\b.*\\s(?:apply|create|install|upgrade|scale|rollout)\\b.*\\bprod)",
    "flags": "i"
  },
  {
    "id": "spend.publish",
    "category": "spend",
    "why": "package publish",
    "re": "^(?:(?:npm|pnpm|bun|cargo|poetry|uv)\\s+publish\\b(?!.*--dry-run)|yarn\\s+(?:npm\\s+)?publish\\b|twine\\s+upload\\b|python\\d*(?:\\.\\d+)?\\s+-m\\s+twine\\s+upload\\b|gem\\s+push\\b|dotnet\\s+nuget\\s+push\\b)",
    "flags": "i"
  },
  {
    "id": "spend.paidApi",
    "category": "spend",
    "why": "paid API call with a known key",
    "re": "^(?:curl|wget|http|https|xh|invoke-webrequest|invoke-restmethod|iwr|irm)\\b.*(?:\\$\\{?|\\$env:|%)(?:(?:OPENAI|ANTHROPIC|CLAUDE|STRIPE|TYPESAFE|GEMINI|GOOGLE_AI|GOOGLE_GENAI|MISTRAL|COHERE|GROQ|REPLICATE|TWILIO|SENDGRID|ELEVENLABS|PERPLEXITY|XAI|DEEPSEEK|OPENROUTER|TOGETHER|FIREWORKS|HF|HUGGINGFACE)\\w*(?:KEY|TOKEN|SECRET)|JEV_TYPESAFE_AI)\\b",
    "flags": "i"
  },
  {
    "id": "egress.gist",
    "category": "egress",
    "why": "gist upload",
    "re": "^gh\\s+gist\\s+(?:create|new|edit)\\b",
    "flags": "i"
  },
  {
    "id": "merge.ghPr",
    "category": "merge",
    "why": "pull request merge",
    "re": "^gh\\s+pr\\s+merge\\b",
    "flags": "i"
  }
];
