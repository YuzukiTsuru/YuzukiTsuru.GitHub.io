---
title: 'LeetCode Notes: Rotate Array'
tags: [C++, Algorithm]
date: 2020-10-19 00:00:00
---

### Rotate Array

Given an array, rotate the elements to the right by _k_ steps, where _k_ is non-negative.

```
Example 1:

Input: [1,2,3,4,5,6,7] and k = 3
Output: [5,6,7,1,2,3,4]
Explanation:
Rotate 1 step to the right: [7,1,2,3,4,5,6]
Rotate 2 steps to the right: [6,7,1,2,3,4,5]
Rotate 3 steps to the right: [5,6,7,1,2,3,4]
```

- Try to come up with as many solutions as you can; there are at least three different ways to solve this problem.
- Could you do it **in-place** with O(1) extra space?

`std::reverse` reverses the order of elements in the range `[first, last)` (including the element pointed to by `first`, excluding the element pointed to by `last`) and has no return value.

### Approaches

##### 1. Three-Reverse Method

Simply call the standard library function to reverse in three passes:

1. First pass: reverse the entire array.
2. Second pass: reverse the first `k` elements.
3. Third pass: reverse the remaining elements back.

```
Example: [1, 2, 3, 4, 5, 6, 7], k = 3
Reverse the whole array -> [7, 6, 5, 4, 3, 2, 1]
Reverse the first 0..k elements -> [5, 6, 7, 4, 3, 2, 1]
Reverse the remaining k..nums.size() elements -> [5, 6, 7, 1, 2, 3, 4]
```

Code:

```cpp
class Solution {
public:
    void rotate(vector<int>& nums, int k) {
        std::reverse(nums.begin(), nums.end());
        std::reverse(nums.begin(), nums.begin() + k % nums.size());
        std::reverse(nums.begin() + k % nums.size(), nums.end());
    }
};
```

##### 2. Brute Force

Take `k % nums.size()` and shift elements one step at a time using `swap`:

```
Example: [1, 2, 3, 4, 5, 6, 7], k = 3
1. Pass 1: [7, 1, 2, 3, 4, 5, 6]
2. Pass 2: [6, 7, 1, 2, 3, 4, 5]
3. Pass 3: [5, 6, 7, 1, 2, 3, 4]
```

```CPP
class Solution {
public:
    void rotate(vector<int>& nums, int k) {
        for(int i = 0; i < k % nums.size(); ++i){
            for(int j = nums.size() - 1; j > 0; --j){
                swap(nums[j], nums[j - 1]);
            }
        }
    }
};
```

### References

```
Author: LeetCode
Link: https://leetcode-cn.com/leetbook/read/top-interview-questions-easy/x2skh7/
Source: LeetCode
Copyright belongs to the author. For commercial reprints, please contact the author for authorization; for non-commercial reprints, please attribute the source.

Author: OrangeMan
Link: https://leetcode-cn.com/problems/rotate-array/solution/cjian-ji-dai-ma-duo-chong-fang-fa-by-orangeman-5/
Source: LeetCode
Copyright belongs to the author. For commercial reprints, please contact the author for authorization; for non-commercial reprints, please attribute the source.
```
