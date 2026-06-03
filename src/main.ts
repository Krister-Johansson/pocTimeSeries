import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  // Allow browser clients (e.g. Apollo Studio Sandbox) to call the endpoint cross-origin.
  app.enableCors();
  app.enableShutdownHooks();
  const port = process.env.PORT ?? 3000;
  await app.listen(port);
  Logger.log(
    `GraphQL endpoint ready at http://localhost:${port}/graphql`,
    'Bootstrap',
  );
}
void bootstrap();
