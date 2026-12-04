$ErrorActionPreference = "Stop"

Write-Host "1. Starting CommerceX Docker stack..." -ForegroundColor Cyan
docker compose up --build -d

Write-Host "2. Waiting for API readiness at http://localhost:4000/ready..." -ForegroundColor Cyan
$ready = $false
for ($i = 0; $i -lt 30; $i++) {
  try {
    $res = Invoke-RestMethod -Uri "http://localhost:4000/ready" -Method Get -TimeoutSec 3
    if ($res.status -eq "ready") {
      $ready = $true
      break
    }
  } catch {}
  Start-Sleep -Seconds 2
}

if (-not $ready) {
  throw "CommerceX API did not become ready in time."
}

Write-Host "3. Applying Prisma migrations, enterprise constraints, and seeding..." -ForegroundColor Cyan
docker compose exec -T api npx prisma migrate deploy
Get-Content "prisma/sql/enterprise_constraints.sql" | docker compose exec -T postgres psql -U commercex -d commercex
docker compose exec -T api npm run prisma:seed

Write-Host "4. Running live-stack E2E tests against PostgreSQL & Redis..." -ForegroundColor Cyan
npm run test:e2e

Write-Host "CommerceX live stack verified successfully!" -ForegroundColor Green
