.PHONY: install build dev docker-build docker-up docker-down docker-scale-up prisma-generate prisma-migrate create-admin

compose_service = api

PARAMS =

install:
	docker-compose exec ${compose_service} npm install

uninstall:
	docker-compose exec ${compose_service} npm uninstall ${PARAMS}

build:
	npm run build

dev:
	npm run start:dev

run-test:
	docker-compose exec ${compose_service} npm test

run-e2e-test:
	docker-compose exec ${compose_service} npm run test:e2e

docker-build:
	docker-compose build

docker-up:
	docker-compose up

init-docker-up:
	docker-compose up -d

docker-down:
	docker-compose down

# Two API instances behind nginx on :8080 (also :3001 and :3002)
docker-scale-up:
	docker-compose --profile scale up --build

# Create an admin, or promote an existing user:
#   make create-admin email=boss@example.com name="Boss" password=...
create-admin:
	docker-compose exec -e ADMIN_EMAIL="$(email)" -e ADMIN_NAME="$(name)" -e ADMIN_PASSWORD="$(password)" ${compose_service} npm run -s create-admin

prisma-migrate:
	docker-compose exec ${compose_service} npx prisma migrate dev

prisma-generate:
	docker-compose exec ${compose_service} npx prisma generate

prisma-migrate-init:
	docker-compose exec ${compose_service} npx prisma migrate dev --name "init"

setup: docker-build init-docker-up prisma-migrate-init

# Development startup
dev-docker:
	docker-compose up --build
