# Deploy QueueForge

The included Blueprint provisions a Docker-based Render web service for React, Express, and the Python LangGraph agent, plus a continuously running Render background worker. Both connect to the same MongoDB Atlas database. Keeping the UI and API on one origin lets the browser use the refresh cookie with standard same-site settings and keeps SSE on the API service. The Blueprint uses Render's paid Starter plan for both services. [Render Blueprint reference](https://render.com/docs/blueprint-spec) · [Background workers](https://render.com/docs/background-workers)

## 1. Push your repository

Create an empty GitHub repository and replace `YOUR-USERNAME` in the URL.

```bash
git init -b main
git add .
git commit -m "Build QueueForge job operations platform"
git remote add origin https://github.com/YOUR-USERNAME/queueforge.git
git push -u origin main
```

The project ignores `.env`, dependencies, and local tooling. Keep production secrets in the hosting dashboards.

## 2. Set up MongoDB Atlas

1. Create an Atlas cluster or select an existing cluster.
2. Create a database user with read/write access to the `queueforge` database. In **Connect → Drivers**, copy the Node.js connection string and use the `queueforge` database in the path.
3. Add the Render outbound CIDR ranges for both services to the Atlas project IP access list. Once the services have been created, find their ranges in **Connect → Outbound**. Redeploy after updating Atlas if the initial deploy ran before network access was in place. [Atlas connection requirements](https://www.mongodb.com/docs/atlas/connect-to-database-deployment/) · [Render outbound addresses](https://render.com/docs/outbound-ip-addresses)

## 3. Create the Render services

1. In Render, choose **New → Blueprint**, connect the GitHub repository, and select its main branch.
2. Enter the same Atlas `MONGODB_URI` for both services when prompted. Deploy the Blueprint. The API service generates a JWT signing secret and uses the provided HTTPS service URL as its web origin.
3. For a custom domain, set `WEB_ORIGIN` on the API service to its exact HTTPS origin. To run webhook jobs, set `WEBHOOK_ALLOWED_HOSTS` on the worker to a comma-separated list of exact DNS hostnames. To enable Groq investigations, set `GROQ_API_KEY` on the API service. To enable scraping, set `METRICS_TOKEN` on the API service and authenticate with `Authorization: Bearer <token>`. [Render environment variables](https://render.com/docs/environment-variables)

## 4. Verify the deployment

Open the Render web service URL, confirm `/api/health` returns `{"status":"ok"}`, and check `/docs/`. Sign up, create a project and queue, then enqueue a `generate-report` job. Confirm it reaches **Completed** and that the attempt timeline appears. Add the resulting public URL to the README once the deployed test passes.
