// Coverage is a statement about one diff. Never infer the candidate's file
// set from a compact (paged) report or from a language-specific collector.
const jvm = file => /(^|\/)src\/main\/(java|kotlin|groovy)\/.+\.(java|kt|groovy)$/.test(file);
function classify(file) {
  if (jvm(file)) return 'jvm';
  if (/(^|\/)src\/main\//.test(file)) return 'review';
  if (/(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$/.test(file)) return 'test';
  if (/\.(md|rst)$/i.test(file)) return 'documentation';
  return 'review';
}
function assess(candidate,proof,report) {
  const issues=[];
  if (!proof || proof.head!==candidate.head || proof.tree!==candidate.tree || !proof.unchanged ||
      proof.outcome!=='passed' || !proof.counts?.passed) issues.push('Run passing tests against this exact HEAD and candidate tree.');
  const required=candidate.files.filter(f=>classify(f)==='jvm');
  const review=candidate.files.filter(f=>classify(f)==='review');
  if (review.length) issues.push('Unsupported production or configuration changes need manual review: '+review.slice(0,5).join(', '));
  if (required.length) {
    if (!report?.id || report.id!==proof?.coverage?.id || report.base!==candidate.head ||
        report.state!=='measured' || report.stale || !report.available || report.testOutcome!=='passed' ||
        !report.summary?.fullyCovered || !report.summary.complete)
      issues.push('Fresh complete changed-line and branch coverage against this HEAD is required.');
    const measured=new Map((report?.files||[]).map(f=>[f.path,f]));
    const gaps=required.filter(path=>{
      const file=measured.get(path);
      return !file?.mapped || file.deleted || !file.counts?.covered || file.counts.missed || file.counts.unknown ||
        file.lines.some(line=>line.missedBranches);
    });
    if (gaps.length) issues.push('Unverified files (including deletions or no executable changes): '+gaps.slice(0,5).join(', '));
  }
  return {ready:issues.length===0,issues,required:required.length,manualReview:review.length};
}
module.exports={assess,classify,jvm};
