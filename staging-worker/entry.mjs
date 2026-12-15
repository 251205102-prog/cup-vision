import headers from '../dist-staging-https/worker-headers.json' with {type:'json'};
import {gate} from './gate.mjs';
export default {fetch:gate(headers)};
