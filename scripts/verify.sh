#!/usr/bin/env bash
# 一键验证：改完内核在部署前必须全绿。
#   build + lint + 单元测试；若设置 SR_VAULT=<test-vault> 再部署并跑 smoke。
# 用法：
#   npm run verify
#   SR_VAULT=/path/to/test-vault VAULT=<vault-name> npm run verify
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== 1/5 build (tsc + esbuild) =="
npm run --silent build

echo "== 2/5 lint =="
npm run --silent lint

echo "== 3/5 unit tests =="
SR_VAULT_HOME="${SR_VAULT_HOME:-}" npm run --silent test

if [ -n "${SR_VAULT:-}" ]; then
	echo "== 4/5 deploy (vault=$SR_VAULT) =="
	npm run --silent deploy
	echo "== 5/5 smoke (vault=${VAULT:-}) =="
	VAULT="${VAULT:-}" bash scripts/smoke.sh
else
	echo "== 4-5/5 deploy + smoke 跳过（未设置 SR_VAULT）=="
fi

echo ""
echo "ALL GREEN ✅"
