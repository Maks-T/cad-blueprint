import { CadError } from '../errors';

export class CadPlotError extends CadError {
  constructor(field: string, message: string) {
    super(field, message);
    this.name = 'CadPlotError';
  }
}
