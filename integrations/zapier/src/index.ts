import type { HttpRequestOptions, ZObject, Bundle } from 'zapier-platform-core';
import { authentication } from './authentication';
import {
  newLeadTrigger,
  updatedLeadTrigger,
  newAccountTrigger,
  newPipelineRecordTrigger,
  updatedPipelineRecordTrigger,
  newFormSubmissionTrigger,
  newCustomEventTrigger,
} from './triggers/hooks';
import {
  createLeadAction,
  updateLeadAction,
  deleteLeadAction,
  createAccountAction,
  createPipelineRecordAction,
  updatePipelineRecordAction,
  createCustomEventAction,
} from './creates/actions';
import {
  findLeadSearch,
  findAccountSearch,
  findPipelineRecordSearch,
} from './searches/searches';

const includeBearerToken = (
  request: HttpRequestOptions,
  _z: ZObject,
  bundle: Bundle
): HttpRequestOptions => {
  if (bundle.authData?.access_token) {
    request.headers = request.headers || {};
    request.headers.Authorization = `Bearer ${bundle.authData.access_token}`;
  }
  return request;
};

export default {
  version: require('../package.json').version,
  platformVersion: require('zapier-platform-core').version,
  authentication,
  beforeRequest: [includeBearerToken],
  triggers: {
    [newLeadTrigger.key]: newLeadTrigger,
    [updatedLeadTrigger.key]: updatedLeadTrigger,
    [newAccountTrigger.key]: newAccountTrigger,
    [newPipelineRecordTrigger.key]: newPipelineRecordTrigger,
    [updatedPipelineRecordTrigger.key]: updatedPipelineRecordTrigger,
    [newFormSubmissionTrigger.key]: newFormSubmissionTrigger,
    [newCustomEventTrigger.key]: newCustomEventTrigger,
  },
  creates: {
    [createLeadAction.key]: createLeadAction,
    [updateLeadAction.key]: updateLeadAction,
    [deleteLeadAction.key]: deleteLeadAction,
    [createAccountAction.key]: createAccountAction,
    [createPipelineRecordAction.key]: createPipelineRecordAction,
    [updatePipelineRecordAction.key]: updatePipelineRecordAction,
    [createCustomEventAction.key]: createCustomEventAction,
  },
  searches: {
    [findLeadSearch.key]: findLeadSearch,
    [findAccountSearch.key]: findAccountSearch,
    [findPipelineRecordSearch.key]: findPipelineRecordSearch,
  },
};
