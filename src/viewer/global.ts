// Сборка для подключения тегом <script> (Filament / Blade без сборщика): всё ядро + вьюпорт в `window.CadBlueprint`
// и готовый элемент <cad-viewer>.
import { defineCadViewer } from './element';

export * from '../index';
export * from './index';

defineCadViewer();
