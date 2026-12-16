import assert from 'node:assert/strict'
import test from 'node:test'

import { buildScholarSearchUrl, buildScholarSearchUrls, extractCitationTitle } from '../src/citationSearch.js'

test('따옴표가 있는 참고문헌에서는 제목만 추출한다', () => {
  assert.equal(extractCitationTitle('[13] A. Author, "A Carefully Quoted Paper Title," Journal of Tests, vol. 2, 2021.'), 'A Carefully Quoted Paper Title')
})

test('et al. 형식에서 저자와 연도를 제외하고 제목을 추출한다', () => {
  assert.equal(extractCitationTitle('Vaswani et al. Attention Is All You Need. 2017.'), 'Attention Is All You Need')
})

test('이름을 모두 적은 긴 저자 목록보다 짧은 제목을 고른다', () => {
  assert.equal(extractCitationTitle('Ashish Vaswani, Noam Shazeer, Niki Parmar, Jakob Uszkoreit, Llion Jones, Aidan N Gomez, Łukasz Kaiser, and Illia Polosukhin. Attention is all you need. In NeurIPS, pages 5998–6008, 2017.'), 'Attention is all you need')
})

test('제목만큼 긴 저자 목록을 제목으로 고르지 않는다', () => {
  for (const [citation, title] of [
    ['Jonas Gehring, Michael Auli, David Grangier, and Yann N. Dauphin. Convolutional sequence to sequence learning. arXiv, 2017.', 'Convolutional sequence to sequence learning'],
    ['Nal Kalchbrenner and Phil Blunsom. Recurrent continuous translation models. In EMNLP, 2013.', 'Recurrent continuous translation models'],
    ['Aäron van den Oord, Nal Kalchbrenner, and Koray Kavukcuoglu. Pixel recurrent neural networks. ICML, 2016.', 'Pixel recurrent neural networks'],
    ['Tongzhou Wang, Jun-Yan Zhu, and Antonio Torralba. Dataset distillation. arXiv preprint arXiv:1811.10959, 2018.', 'Dataset distillation'],
    ['Lee et al. Deep Residual Learning and Highway Networks. 2016.', 'Deep Residual Learning and Highway Networks'],
  ]) assert.equal(extractCitationTitle(citation), title)
})

test('학회 논문집 이름을 제목으로 고르지 않는다', () => {
  assert.equal(extractCitationTitle('Vinyals & Kaiser, Koo, Petrov, Sutskever, and Hinton. Grammar as a foreign language. In Advances in Neural Information Processing Systems, 2015.'), 'Grammar as a foreign language')
})

test('APA 형식에서 저자, 게재처, DOI를 제외하고 제목을 추출한다', () => {
  assert.equal(extractCitationTitle('Smith, J., Doe, A. (2020). Reliable Widget Detection at Scale. Journal of Widgets, 4(2), 10-20. https://doi.org/10.1234/widgets'), 'Reliable Widget Detection at Scale')
})

test('연도가 맨 끝에 오는 형식에서도 제목을 추출한다', () => {
  for (const [citation, title] of [
    ['Senior, A. W. et al. Improved protein structure prediction using potentials from deep learning. Nature 577, 706–710 (2020).', 'Improved protein structure prediction using potentials from deep learning'],
    ['Anfinsen, C. B. Principles that govern the folding of protein chains. Science 181, 223–230 (1973).', 'Principles that govern the folding of protein chains'],
  ]) assert.equal(extractCitationTitle(citation), title)
})

test('다중 참고문헌은 제목별 독립 Scholar 검색 URL을 만든다', () => {
  const urls = buildScholarSearchUrls([
    'Vaswani et al. Attention Is All You Need. 2017.',
    'He et al. Deep Residual Learning for Image Recognition. In CVPR, 2016.',
    'A. Author, "A Carefully Quoted Paper Title," Journal of Tests, 2021.',
  ]).map(value => new URL(value).searchParams.get('q'))

  assert.deepEqual(urls, [
    '"Attention Is All You Need"',
    '"Deep Residual Learning for Image Recognition"',
    '"A Carefully Quoted Paper Title"',
  ])
  assert.ok(urls.every(query => !query.includes(' OR ')))
})

test('단일 Scholar 검색은 기존처럼 제목 하나만 검색한다', () => {
  const url = new URL(buildScholarSearchUrl(
    'Vaswani et al. Attention Is All You Need. 2017.',
  ))
  assert.equal(url.searchParams.get('q'), '"Attention Is All You Need"')
})
