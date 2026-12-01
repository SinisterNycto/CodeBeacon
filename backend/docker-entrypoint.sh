#!/bin/sh
# Apply pending migrations, then hand PID 1 to node so it gets SIGTERM
# directly and can drain in-flight reviews.
set -e
node_modules/.bin/prisma migrate deploy
exec node dist/index.js
