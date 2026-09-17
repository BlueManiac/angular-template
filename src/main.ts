import { provideZonelessChangeDetection } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { AppComponent } from './app/app.component';
import { appConfig } from './app/app.config';
import { startRuntimeObserver } from './infrastructure/agent/runtime-observer';

startRuntimeObserver();

bootstrapApplication(AppComponent, {
  ...appConfig,
  providers: [...appConfig.providers, provideZonelessChangeDetection()],
}).catch((error: unknown) => console.error(error));